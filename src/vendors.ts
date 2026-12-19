import { BadRequestException, Body, CanActivate, ConflictException, Controller, ExecutionContext, ForbiddenException, Get, Inject, Injectable, Module, NotFoundException, Param, Patch, Post, Req, ServiceUnavailableException, UnauthorizedException, UseGuards } from '@nestjs/common';
import { InjectConnection, InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { hash } from 'bcryptjs';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { Connection, Model, Schema as MongoSchema, Types } from 'mongoose';
import { AuthGuard, AuthModule, Principal } from './auth/auth';
import { User, UserSchema } from './auth/models';
import { readConfig } from './config';
import { EmailModule, EmailService } from './email';

@Schema({ timestamps: true })
export class VendorApplication {
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, ref: User.name, unique: true, index: true }) userId!: Types.ObjectId;
  @Prop({ required: true, maxlength: 120 }) businessName!: string;
  @Prop({ required: true, enum: ['SUBMITTED', 'APPROVED', 'REJECTED'], default: 'SUBMITTED', index: true }) status!: string;
}
export const VendorApplicationSchema = SchemaFactory.createForClass(VendorApplication);
@Schema({ timestamps: true })
class VendorPhoneChallenge {
  @Prop({ required: true, unique: true }) phone!: string;
  @Prop({ required: true, select: false }) codeHash!: string;
  @Prop({ required: true }) sentAt!: Date;
  @Prop({ required: true }) expiresAt!: Date;
  @Prop({ default: 0 }) attempts!: number;
  @Prop({ default: false }) used!: boolean;
}
const VendorPhoneChallengeSchema = SchemaFactory.createForClass(VendorPhoneChallenge);
@Schema({ timestamps: true })
class VendorEmailChallenge {
  @Prop({ required: true, unique: true }) email!: string;
  @Prop({ required: true, select: false }) codeHash!: string;
  @Prop({ required: true }) sentAt!: Date;
  @Prop({ required: true }) expiresAt!: Date;
  @Prop({ default: 0 }) attempts!: number;
  @Prop({ default: false }) used!: boolean;
}
const VendorEmailChallengeSchema = SchemaFactory.createForClass(VendorEmailChallenge);
class VendorPhoneDto { @IsString() @MinLength(4) @MaxLength(30) phone!: string; }
class VendorEmailDto { @IsEmail() @MaxLength(254) email!: string; }
class VerifyVendorPhoneDto extends VendorPhoneDto { @IsString() @Matches(/^\d{6}$/) code!: string; }
class VerifyVendorEmailDto extends VendorEmailDto { @IsString() @Matches(/^\d{6}$/) code!: string; }
class ApplyDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(12) @MaxLength(72) password!: string;
  @IsString() @MinLength(2) @MaxLength(120) businessName!: string;
  @IsString() @MinLength(4) @MaxLength(30) phone!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
  @IsString() @Matches(/^\d{6}$/) emailCode!: string;
}
type AuthenticatedRequest = { user: Principal };
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (request.user?.role !== 'admin') throw new ForbiddenException('Administrator access required');
    return true;
  }
}
@Injectable()
class VendorService {
  private readonly config = readConfig();
  constructor(@InjectConnection() private connection: Connection, @InjectModel(User.name) private users: Model<User>, @InjectModel(VendorApplication.name) private applications: Model<VendorApplication>, @InjectModel(VendorPhoneChallenge.name) private challenges: Model<VendorPhoneChallenge>, @InjectModel(VendorEmailChallenge.name) private emailChallenges: Model<VendorEmailChallenge>, @Inject(EmailService) private emailService: EmailService) {}
  private phone(value: string) {
    const parsed = parsePhoneNumberFromString(value, 'IN');
    if (!parsed || !parsed.isValid() || parsed.country !== 'IN') throw new BadRequestException('Enter a valid Indian mobile number');
    return parsed.number;
  }
  private digest(phone: string, code: string) { return createHmac('sha256', this.config.JWT_ACCESS_SECRET).update(`vendor:${phone}:${code}`).digest('hex'); }
  private emailDigest(email: string, code: string) { return createHmac('sha256', this.config.JWT_ACCESS_SECRET).update(`vendor-email:${email}:${code}`).digest('hex'); }
  async requestEmailCode(dto: VendorEmailDto) {
    const email = dto.email.trim().toLowerCase(), now = new Date();
    const code = this.config.EMAIL_VERIFICATION_TEST_CODE ?? String(randomInt(0, 1_000_000)).padStart(6, '0');
    const codeHash = this.emailDigest(email, code);
    const cutoff = new Date(now.getTime() - this.config.OTP_RESEND_INTERVAL_SECONDS * 1000);
    try {
      await this.emailChallenges.findOneAndUpdate({ email, $or: [{ sentAt: { $lte: cutoff } }, { sentAt: { $exists: false } }] }, { $set: { email, codeHash, sentAt: now, expiresAt: new Date(now.getTime() + this.config.OTP_EXPIRY_SECONDS * 1000), attempts: 0, used: false } }, { upsert: true, new: true }).exec();
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) throw new BadRequestException('Please wait before requesting another code');
      throw error;
    }
    try {
      if (!this.config.EMAIL_VERIFICATION_TEST_CODE) await this.emailService.sendVendorVerification(email, code);
    } catch (error) {
      await this.emailChallenges.deleteOne({ email, codeHash });
      throw error;
    }
    return { resendAfterSeconds: this.config.OTP_RESEND_INTERVAL_SECONDS, ...(this.config.EMAIL_VERIFICATION_TEST_CODE ? { testCode: code } : {}) };
  }
  async requestCode(dto: VendorPhoneDto) {
    if (this.config.OTP_PROVIDER !== 'mock' || !this.config.OTP_STATIC_CODE) throw new ServiceUnavailableException('Phone verification is unavailable');
    const phone = this.phone(dto.phone), now = new Date();
    const cutoff = new Date(now.getTime() - this.config.OTP_RESEND_INTERVAL_SECONDS * 1000);
    try {
      await this.challenges.findOneAndUpdate({ phone, $or: [{ sentAt: { $lte: cutoff } }, { sentAt: { $exists: false } }] }, { $set: { phone, codeHash: this.digest(phone, this.config.OTP_STATIC_CODE), sentAt: now, expiresAt: new Date(now.getTime() + this.config.OTP_EXPIRY_SECONDS * 1000), attempts: 0, used: false } }, { upsert: true, new: true }).exec();
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) throw new BadRequestException('Please wait before requesting another code');
      throw error;
    }
    return { resendAfterSeconds: this.config.OTP_RESEND_INTERVAL_SECONDS, developmentCode: this.config.OTP_STATIC_CODE };
  }
  private async verifyPhone(dto: VerifyVendorPhoneDto) {
    if (this.config.OTP_PROVIDER !== 'mock') throw new ServiceUnavailableException('Phone verification is unavailable');
    const phone = this.phone(dto.phone);
    const challenge = await this.challenges.findOneAndUpdate({ phone, used: false, expiresAt: { $gt: new Date() }, attempts: { $lt: this.config.OTP_MAX_ATTEMPTS } }, { $inc: { attempts: 1 } }, { new: true }).select('+codeHash').exec();
    if (!challenge) throw new UnauthorizedException('Code is invalid, expired or exhausted');
    const actual = Buffer.from(challenge.codeHash, 'hex'), expected = Buffer.from(this.digest(phone, dto.code), 'hex');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new UnauthorizedException('Code is invalid, expired or exhausted');
    const active = await this.challenges.updateOne({ _id: challenge._id, codeHash: challenge.codeHash, used: false, expiresAt: { $gt: new Date() }, attempts: { $gt: 0 } }, { $inc: { attempts: -1 } });
    if (!active.modifiedCount) throw new UnauthorizedException('Code is invalid, expired or exhausted');
    return challenge;
  }
  private async verifyEmail(dto: VerifyVendorEmailDto) {
    const email = dto.email.trim().toLowerCase();
    const emailChallenge = await this.emailChallenges.findOneAndUpdate({ email, used: false, expiresAt: { $gt: new Date() }, attempts: { $lt: this.config.OTP_MAX_ATTEMPTS } }, { $inc: { attempts: 1 } }, { new: true }).select('+codeHash').exec();
    if (!emailChallenge) throw new UnauthorizedException('Code is invalid, expired or exhausted');
    const actualEmail = Buffer.from(emailChallenge.codeHash, 'hex'), expectedEmail = Buffer.from(this.emailDigest(email, dto.code), 'hex');
    if (actualEmail.length !== expectedEmail.length || !timingSafeEqual(actualEmail, expectedEmail)) throw new UnauthorizedException('Code is invalid, expired or exhausted');
    const active = await this.emailChallenges.updateOne({ _id: emailChallenge._id, codeHash: emailChallenge.codeHash, used: false, expiresAt: { $gt: new Date() }, attempts: { $gt: 0 } }, { $inc: { attempts: -1 } });
    if (!active.modifiedCount) throw new UnauthorizedException('Code is invalid, expired or exhausted');
    return emailChallenge;
  }
  async checkPhone(dto: VerifyVendorPhoneDto) { await this.verifyPhone(dto); return { verified: true }; }
  async checkEmail(dto: VerifyVendorEmailDto) { await this.verifyEmail(dto); return { verified: true }; }
  async apply(dto: ApplyDto) {
    const name = dto.businessName.trim();
    if (name.length < 2 || Buffer.byteLength(dto.password) > 72) throw new ConflictException('Invalid application');
    const phone = this.phone(dto.phone), email = dto.email.trim().toLowerCase();
    const challenge = await this.verifyPhone({ phone: dto.phone, code: dto.code });
    const emailChallenge = await this.verifyEmail({ email: dto.email, code: dto.emailCode });
    const passwordHash = await hash(dto.password, 12);
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const consumed = await this.challenges.updateOne({ _id: challenge._id, codeHash: challenge.codeHash, used: false, expiresAt: { $gt: new Date() } }, { $set: { used: true } }, { session });
        if (!consumed.modifiedCount) throw new UnauthorizedException('Code is invalid, expired or exhausted');
        const emailConsumed = await this.emailChallenges.updateOne({ _id: emailChallenge._id, codeHash: emailChallenge.codeHash, used: false, expiresAt: { $gt: new Date() } }, { $set: { used: true } }, { session });
        if (!emailConsumed.modifiedCount) throw new UnauthorizedException('Code is invalid, expired or exhausted');
        const [user] = await this.users.create([{ email, emailVerified: true, emailVerifiedAt: new Date(), passwordHash, role: 'vendor', phone, countryCode: '+91', phoneVerified: true, phoneVerifiedAt: new Date() }], { session });
        await this.applications.create([{ userId: user._id, businessName: name, status: 'SUBMITTED' }], { session });
      });
      return { status: 'SUBMITTED' };
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) throw new ConflictException('Unable to create application');
      throw error;
    } finally { await session.endSession(); }
  }
  async own(user: Principal) {
    if (user.role !== 'vendor') throw new ForbiddenException('Vendor access required');
    const application = await this.applications.findOne({ userId: user.id }).lean().exec();
    if (!application) throw new ForbiddenException('Vendor application unavailable');
    return { businessName: application.businessName, status: application.status };
  }
  async list() {
    return this.applications.aggregate([
      { $sort: { createdAt: -1 } },
      { $limit: 100 },
      { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'account' } },
      { $unwind: '$account' },
      { $project: { _id: 0, id: { $toString: '$_id' }, businessName: 1, status: 1, email: '$account.email' } },
    ]).exec();
  }
  async listVendors() {
    // Aggregate only the public operational fields needed by administrators; never return password hashes.
    return this.applications.aggregate([
      { $match: { status: 'APPROVED' } },
      { $sort: { createdAt: -1 } },
      { $limit: 100 },
      { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'account' } },
      { $unwind: '$account' },
      { $lookup: { from: 'products', let: { vendorId: '$userId' }, pipeline: [{ $match: { $expr: { $eq: ['$vendorId', '$$vendorId'] } } }, { $count: 'value' }], as: 'catalogue' } },
      { $project: { _id: 0, id: { $toString: '$userId' }, businessName: 1, email: '$account.email', suspended: '$account.suspended', productCount: { $ifNull: [{ $arrayElemAt: ['$catalogue.value', 0] }, 0] } } },
    ]).exec();
  }
  developmentTarget() {
    if (process.env.NODE_ENV !== 'development') throw new NotFoundException();
    return { environment: 'development', host: this.connection.host, port: this.connection.port, database: this.connection.name };
  }
  async decide(id: string, status: 'APPROVED' | 'REJECTED') {
    if (!Types.ObjectId.isValid(id)) throw new ConflictException('Invalid application');
    const item = await this.applications.findOneAndUpdate({ _id: id, status: 'SUBMITTED' }, { $set: { status } }, { new: true }).exec();
    if (!item) throw new ConflictException('Application not found or already reviewed');
    return { id: item._id.toString(), status: item.status };
  }
}
@Controller('vendor')
class VendorController {
  constructor(@Inject(VendorService) private vendors: VendorService) {}
  @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('request-phone-code') requestCode(@Body() dto: VendorPhoneDto) { return this.vendors.requestCode(dto); }
  @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('request-email-code') requestEmailCode(@Body() dto: VendorEmailDto) { return this.vendors.requestEmailCode(dto); }
  @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('verify-phone-code') verifyPhoneCode(@Body() dto: VerifyVendorPhoneDto) { return this.vendors.checkPhone(dto); }
  @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('verify-email-code') verifyEmailCode(@Body() dto: VerifyVendorEmailDto) { return this.vendors.checkEmail(dto); }
  @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('applications') apply(@Body() dto: ApplyDto) { return this.vendors.apply(dto); }
  @UseGuards(AuthGuard) @Get('application') own(@Req() req: AuthenticatedRequest) { return this.vendors.own(req.user); }
}
@Controller('admin/vendor-applications')
@UseGuards(AuthGuard, AdminGuard)
class AdminVendorController {
  constructor(@Inject(VendorService) private vendors: VendorService) {}
  @Get() list() { return this.vendors.list(); }
  @Patch(':id/approve') approve(@Param('id') id: string) { return this.vendors.decide(id, 'APPROVED'); }
  @Patch(':id/reject') reject(@Param('id') id: string) { return this.vendors.decide(id, 'REJECTED'); }
}
@Controller('admin/vendors')
@UseGuards(AuthGuard, AdminGuard)
class AdminVendorManagementController {
  constructor(@Inject(VendorService) private vendors: VendorService) {}
  @Get() list() { return this.vendors.listVendors(); }
  @Get('development-target') developmentTarget() { return this.vendors.developmentTarget(); }
}
@Module({ imports: [AuthModule, EmailModule, MongooseModule.forFeature([{ name: User.name, schema: UserSchema }, { name: VendorApplication.name, schema: VendorApplicationSchema }, { name: VendorPhoneChallenge.name, schema: VendorPhoneChallengeSchema }, { name: VendorEmailChallenge.name, schema: VendorEmailChallengeSchema }])], controllers: [VendorController, AdminVendorController, AdminVendorManagementController], providers: [VendorService, AdminGuard] })
export class VendorsModule {}
