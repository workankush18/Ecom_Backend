import { BadRequestException, CanActivate, ConflictException, Controller, ExecutionContext, Get, Inject, Injectable, Module, Post, Body, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { InjectModel, MongooseModule } from '@nestjs/mongoose';
import { Throttle } from '@nestjs/throttler';
import { compare, hash, hashSync } from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { CredentialsDto, TokenDto } from './dto';
import { Session, SessionSchema, User, UserSchema, UserRole } from './models';
import { readConfig } from '../config';
import { EmailModule, EmailService } from '../email';

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const dummyHash = hashSync(randomBytes(32).toString('hex'), 12);
const TTL = 30 * 24 * 60 * 60 * 1000;
export type Principal = { id: string; email?: string; role: UserRole; sessionId: string; impersonatedBy?: string; impersonatorSessionId?: string };
type Impersonation = { adminId: Types.ObjectId; adminSessionId: Types.ObjectId; role: 'customer' | 'vendor' };
@Injectable()
export class AuthService {
  constructor(@InjectModel(User.name) private users: Model<User>, @InjectModel(Session.name) private sessions: Model<Session>, @Inject(JwtService) private jwt: JwtService, @Inject(EmailService) private email: EmailService) {}
  private validatePassword(password: string) {
    if (Buffer.byteLength(password, 'utf8') > 72) throw new BadRequestException('Password must be at most 72 UTF-8 bytes');
  }
  async register(dto: CredentialsDto) {
    this.validatePassword(dto.password);
    const passwordHash = await hash(dto.password, 12);
    try {
      const user = await this.users.create({ email: dto.email.trim().toLowerCase(), passwordHash, role: 'customer' });
      const session = await this.createSession(user._id, user.email, user.role);
      if (user.email) void this.email.welcome(user.email);
      return session;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) throw new ConflictException('Unable to register account');
      throw error;
    }
  }
  async login(dto: CredentialsDto) {
    this.validatePassword(dto.password);
    const user = await this.users.findOne({ email: dto.email.trim().toLowerCase() }).select('+passwordHash').exec();
    const valid = await compare(dto.password, user?.passwordHash ?? dummyHash);
    if (!user || !valid || user.suspended) throw new UnauthorizedException('Invalid credentials');
    return this.createSession(user._id, user.email, user.role);
  }
  async createSession(userId: Types.ObjectId, email: string | undefined, role: UserRole, impersonation?: Impersonation) {
    const secret = randomBytes(32).toString('base64url');
    const session = await this.sessions.create({ userId, refreshHash: hashToken(secret), expiresAt: new Date(Date.now() + (impersonation ? 60 * 60 * 1000 : TTL)), ...(impersonation && { impersonatedBy: impersonation.adminId, impersonatorSessionId: impersonation.adminSessionId, impersonatedRole: impersonation.role }) });
    return this.tokens(userId.toString(), session._id.toString(), secret, email, role, impersonation?.adminId.toString());
  }
  private async tokens(userId: string, sessionId: string, secret: string, email: string | undefined, role: UserRole, adminId?: string) {
    const accessToken = await this.jwt.signAsync({ sub: userId, sid: sessionId }, { expiresIn: '15m' });
    return { accessToken, refreshToken: `${sessionId}.${secret}`, tokenType: 'Bearer', expiresIn: 900, user: { id: userId, email, role }, ...(adminId && { impersonation: { adminId } }) };
  }
  private async validImpersonation(session: Session, user: User) {
    if (!session.impersonatedBy && !session.impersonatorSessionId && !session.impersonatedRole) return true;
    if (!session.impersonatedBy || !session.impersonatorSessionId || !session.impersonatedRole || user.role !== session.impersonatedRole) return false;
    const [admin, adminSession] = await Promise.all([
      this.users.findOne({ _id: session.impersonatedBy, role: 'admin', suspended: { $ne: true } }).lean().exec(),
      this.sessions.findOne({ _id: session.impersonatorSessionId, userId: session.impersonatedBy, revoked: false, expiresAt: { $gt: new Date() }, impersonatedBy: { $exists: false } }).lean().exec(),
    ]);
    return !!admin && !!adminSession;
  }
  async refresh(token: string) {
    const parts = token.split('.');
    if (parts.length !== 2 || !Types.ObjectId.isValid(parts[0]) || !/^[\w-]{43}$/.test(parts[1])) throw new UnauthorizedException('Invalid session');
    const nextSecret = randomBytes(32).toString('base64url');
    const session = await this.sessions.findOneAndUpdate({ _id: parts[0], refreshHash: hashToken(parts[1]), revoked: false, expiresAt: { $gt: new Date() } }, { $set: { refreshHash: hashToken(nextSecret) } }, { new: true }).exec();
    if (!session) throw new UnauthorizedException('Invalid session');
    const user = await this.users.findById(session.userId).exec();
    if (!user || user.suspended || !await this.validImpersonation(session, user)) { await this.sessions.updateOne({ _id: session._id }, { $set: { revoked: true } }); throw new UnauthorizedException('Invalid session'); }
    return this.tokens(user._id.toString(), session._id.toString(), nextSecret, user.email, user.role, session.impersonatedBy?.toString());
  }
  async authenticate(token: string): Promise<Principal> {
    let payload: { sub: string; sid: string };
    try { payload = await this.jwt.verifyAsync<{ sub: string; sid: string }>(token); }
    catch { throw new UnauthorizedException('Invalid or expired session'); }
    try {
      if (!Types.ObjectId.isValid(payload.sub) || !Types.ObjectId.isValid(payload.sid)) throw new Error('Invalid claims');
      const session = await this.sessions.findOne({ _id: payload.sid, userId: payload.sub, revoked: false, expiresAt: { $gt: new Date() } }).exec();
      if (!session) throw new Error('Revoked session');
      const user = await this.users.findById(payload.sub).exec();
      if (!user || user.suspended || !await this.validImpersonation(session, user)) throw new Error('Invalid account');
      return { id: user._id.toString(), email: user.email, role: user.role, sessionId: payload.sid, ...(session.impersonatedBy && { impersonatedBy: session.impersonatedBy.toString(), impersonatorSessionId: session.impersonatorSessionId?.toString() }) };
    } catch (error) {
      if (error instanceof Error && ['Invalid claims', 'Revoked session', 'Invalid account'].includes(error.message)) throw new UnauthorizedException('Invalid or expired session');
      throw error;
    }
  }
  async logout(principal: Principal) { await this.sessions.updateOne({ _id: principal.sessionId, userId: principal.id }, { $set: { revoked: true } }); return { success: true }; }
}
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(AuthService) private auth: AuthService) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{ headers: { authorization?: string }; user?: Principal }>();
    const match = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '');
    if (!match) throw new UnauthorizedException('Authentication required');
    request.user = await this.auth.authenticate(match[1]);
    return true;
  }
}
@Controller('auth')
class AuthController {
  constructor(@Inject(AuthService) private auth: AuthService) {}
  @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('register') register(@Body() dto: CredentialsDto) { return this.auth.register(dto); }
  @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('login') login(@Body() dto: CredentialsDto) { return this.auth.login(dto); }
  @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('refresh') refresh(@Body() dto: TokenDto) { return this.auth.refresh(dto.refreshToken); }
  @UseGuards(AuthGuard) @Get('me') me(@Req() request: { user: Principal }) { return request.user; }
  @UseGuards(AuthGuard) @Post('logout') logout(@Req() request: { user: Principal }) { return this.auth.logout(request.user); }
}

@Module({
  imports: [EmailModule, MongooseModule.forFeature([{ name: User.name, schema: UserSchema }, { name: Session.name, schema: SessionSchema }]), JwtModule.register({ secret: readConfig().JWT_ACCESS_SECRET })],
  controllers: [AuthController], providers: [AuthService, AuthGuard], exports: [AuthService, AuthGuard],
})
export class AuthModule {}
