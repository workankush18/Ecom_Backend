import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Inject, Injectable, Module, Post, ServiceUnavailableException, UnauthorizedException, UseGuards, Get, Req } from '@nestjs/common';
import { InjectModel, MongooseModule } from '@nestjs/mongoose';
import { Throttle } from '@nestjs/throttler';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Model } from 'mongoose';
import { parsePhoneNumberFromString, CountryCode } from 'libphonenumber-js/max';
import { readConfig } from '../config';
import { EmailModule, EmailService } from '../email';
import { AuthGuard, AuthModule, AuthService, Principal } from './auth';
import { OtpChallenge, OtpChallengeSchema, User, UserSchema } from './models';

class PhoneDto {
  @ApiProperty({ example: 'IN', description: 'ISO 3166-1 alpha-2 country code' }) @IsString() @Length(2, 2) @Matches(/^[A-Z]{2}$/) country!: string;
  @ApiProperty({ example: '9876543210' }) @IsString() @MinLength(4) @MaxLength(30) phone!: string;
}
class VerifyDto extends PhoneDto { @ApiProperty({ description: 'Six-digit one-time code' }) @Matches(/^\d{6}$/) code!: string; }
class ProfileDto {
  @ApiProperty() @IsString() @Length(43, 43) @Matches(/^[\w-]+$/) profileToken!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(100) fullName!: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(254) email?: string;
  @ApiProperty() @IsBoolean() @IsIn([true]) termsAccepted!: boolean;
  @ApiProperty() @IsBoolean() marketingConsent!: boolean;
  @ApiProperty({ enum: ['en', 'hi'] }) @IsIn(['en', 'hi']) preferredLanguage!: string;
}
class LinkPhoneDto { @ApiProperty() @IsString() @Length(43, 43) @Matches(/^[\w-]+$/) profileToken!: string; }
const tokenHash = (value: string) => createHash('sha256').update(value).digest('hex');
interface OtpProvider { send(phone: string, code: string): Promise<void>; }
class MockOtpProvider implements OtpProvider { async send(_phone: string, _code: string) {} }
@Injectable()
class CustomerAuthService {
  private config = readConfig();
  private provider: OtpProvider = new MockOtpProvider();
  constructor(@InjectModel(User.name) private users: Model<User>, @InjectModel(OtpChallenge.name) private challenges: Model<OtpChallenge>, @Inject(AuthService) private auth: AuthService, @Inject(EmailService) private email: EmailService) {}
  private phone(dto: PhoneDto) {
    const parsed = parsePhoneNumberFromString(dto.phone, dto.country as CountryCode);
    if (!parsed || !parsed.isValid() || parsed.country !== dto.country) throw new BadRequestException('Enter a valid phone number for the selected country');
    return { phone: parsed.number, countryCode: `+${parsed.countryCallingCode}` };
  }
  private digest(phone: string, code: string) { return createHmac('sha256', this.config.JWT_ACCESS_SECRET).update(`${phone}:${code}`).digest('hex'); }
  async request(dto: PhoneDto) {
    if (this.config.OTP_PROVIDER !== 'mock' || !this.config.OTP_STATIC_CODE) throw new ServiceUnavailableException('Phone authentication is unavailable');
    const { phone, countryCode } = this.phone(dto); const now = new Date();
    const cutoff = new Date(now.getTime() - this.config.OTP_RESEND_INTERVAL_SECONDS * 1000);
    try {
      const challenge = await this.challenges.findOneAndUpdate({ phone, $or: [{ sentAt: { $lte: cutoff } }, { sentAt: { $exists: false } }] }, { $set: { phone, countryCode, codeHash: this.digest(phone, this.config.OTP_STATIC_CODE), sentAt: now, expiresAt: new Date(now.getTime() + this.config.OTP_EXPIRY_SECONDS * 1000), attempts: 0, used: false }, $unset: { profileHash: 1, profileExpiresAt: 1 } }, { upsert: true, new: true }).exec();
      if (!challenge) throw new BadRequestException('Please wait before requesting another code');
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) throw new BadRequestException('Please wait before requesting another code');
      throw error;
    }
    await this.provider.send(phone, this.config.OTP_STATIC_CODE);
    return { resendAfterSeconds: this.config.OTP_RESEND_INTERVAL_SECONDS };
  }
  async verify(dto: VerifyDto, linking = false) {
    if (this.config.OTP_PROVIDER !== 'mock') throw new ServiceUnavailableException('Phone authentication is unavailable');
    const { phone } = this.phone(dto);
    const challenge = await this.challenges.findOneAndUpdate({ phone, used: false, expiresAt: { $gt: new Date() }, attempts: { $lt: this.config.OTP_MAX_ATTEMPTS } }, { $inc: { attempts: 1 } }, { new: true }).select('+codeHash').exec();
    if (!challenge) throw new UnauthorizedException('Code is invalid, expired or exhausted');
    const actual = Buffer.from(challenge.codeHash, 'hex'); const expected = Buffer.from(this.digest(phone, dto.code), 'hex');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new UnauthorizedException('Code is invalid, expired or exhausted');
    const profileToken = randomBytes(32).toString('base64url');
    const consumed = await this.challenges.findOneAndUpdate({ _id: challenge._id, used: false, expiresAt: { $gt: new Date() } }, { $set: { used: true, profileHash: tokenHash(profileToken), profileExpiresAt: new Date(Date.now() + 10 * 60 * 1000) } }, { new: true }).exec();
    if (!consumed) throw new UnauthorizedException('Code is invalid, expired or exhausted');
    const user = await this.users.findOne({ phone, phoneVerified: true, role: 'customer' }).exec();
    if (linking && user) {
      await this.challenges.updateOne({ _id: challenge._id }, { $unset: { profileHash: 1, profileExpiresAt: 1 } });
      throw new ConflictException('This phone number already belongs to an account');
    }
    if (user) {
      if (user.suspended) throw new UnauthorizedException('Account unavailable');
      await this.challenges.updateOne({ _id: challenge._id }, { $unset: { profileHash: 1, profileExpiresAt: 1 } });
      return { registered: true, ...(await this.auth.createSession(user._id, user.email, user.role)) };
    }
    return { registered: false, profileToken };
  }
  async linkPhone(principal: Principal, dto: LinkPhoneDto) {
    const proof = tokenHash(dto.profileToken);
    const challenge = await this.challenges.findOne({ profileHash: proof, profileExpiresAt: { $gt: new Date() }, used: true }).exec();
    if (!challenge) throw new UnauthorizedException('Verification expired');
    try {
      const user = await this.users.findOneAndUpdate({ _id: principal.id, role: 'customer', phoneVerified: { $ne: true } }, { $set: { phone: challenge.phone, countryCode: challenge.countryCode, phoneVerified: true, phoneVerifiedAt: new Date() } }, { new: true }).exec();
      if (!user) throw new ConflictException('Account already has a verified phone number');
      await this.challenges.updateOne({ _id: challenge._id, profileHash: proof }, { $unset: { profileHash: 1, profileExpiresAt: 1 } });
      return { success: true };
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) throw new ConflictException('This phone number already belongs to an account');
      throw error;
    }
  }
  async complete(dto: ProfileDto) {
    const fullName = dto.fullName.trim(); if (!fullName) throw new BadRequestException('Full name is required');
    const challenge = await this.challenges.findOne({ profileHash: tokenHash(dto.profileToken), profileExpiresAt: { $gt: new Date() }, used: true }).select('+profileHash').exec();
    if (!challenge) throw new UnauthorizedException('Verification expired');
    try {
      const user = await this.users.create({ fullName, ...(dto.email ? { email: dto.email.trim().toLowerCase() } : {}), phone: challenge.phone, countryCode: challenge.countryCode, phoneVerified: true, phoneVerifiedAt: new Date(), role: 'customer', authenticationMethod: 'phone', termsAcceptedAt: new Date(), marketingConsent: dto.marketingConsent, preferredLanguage: dto.preferredLanguage });
      await this.challenges.updateOne({ _id: challenge._id, profileHash: tokenHash(dto.profileToken) }, { $unset: { profileHash: 1, profileExpiresAt: 1 } });
      const session = await this.auth.createSession(user._id, user.email, user.role);
      if (user.email) void this.email.welcome(user.email, fullName);
      return session;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) throw new ConflictException('Phone or email already belongs to an account. Sign in using your existing account.');
      throw error;
    }
  }
}
@ApiTags('customer authentication')
@Controller('auth/customer')
class CustomerAuthController {
  constructor(@Inject(CustomerAuthService) private customer: CustomerAuthService, @Inject(AuthService) private auth: AuthService) {}
  @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('request-otp') request(@Body() dto: PhoneDto) { return this.customer.request(dto); }
  @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('verify-otp') verify(@Body() dto: VerifyDto) { return this.customer.verify(dto); }
  @UseGuards(AuthGuard) @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('verify-link-otp') verifyLink(@Req() req: {user: Principal}, @Body() dto: VerifyDto) { if (req.user.role !== 'customer') throw new UnauthorizedException(); if (req.user.impersonatedBy) throw new ForbiddenException('Phone verification is unavailable during administrator access'); return this.customer.verify(dto, true); }
  @UseGuards(AuthGuard) @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('link-phone') link(@Req() req: {user: Principal}, @Body() dto: LinkPhoneDto) { if (req.user.role !== 'customer') throw new UnauthorizedException(); if (req.user.impersonatedBy) throw new ForbiddenException('Phone verification is unavailable during administrator access'); return this.customer.linkPhone(req.user, dto); }
  @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('complete-profile') complete(@Body() dto: ProfileDto) { return this.customer.complete(dto); }
  @UseGuards(AuthGuard) @Get('me') me(@Req() req: {user: Principal}) { if (req.user.role !== 'customer') throw new UnauthorizedException(); return req.user; }
}
@Module({ imports: [AuthModule, EmailModule, MongooseModule.forFeature([{ name: User.name, schema: UserSchema }, { name: OtpChallenge.name, schema: OtpChallengeSchema }])], controllers: [CustomerAuthController], providers: [CustomerAuthService] })
export class CustomerAuthModule {}
