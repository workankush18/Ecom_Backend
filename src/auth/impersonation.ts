import { BadRequestException, Body, CallHandler, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, HttpException, Inject, Injectable, Module, NestInterceptor, Post, Query, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsMongoId, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { createHash, randomBytes } from 'node:crypto';
import { Model, Schema as MongoSchema, Types } from 'mongoose';
import { catchError, defer, from, mergeMap, throwError } from 'rxjs';
import { AuthGuard, AuthModule, AuthService, Principal } from './auth';
import { Session, SessionSchema, User, UserSchema } from './models';

// Tickets are secret, single-use and short-lived; the separate audit record survives expiry.
@Schema({ timestamps: true })
class ImpersonationTicket {
  @Prop({ required: true, unique: true, select: false }) tokenHash!: string;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) adminId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) adminSessionId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) targetId!: Types.ObjectId;
  @Prop({ required: true, enum: ['vendor', 'customer'] }) role!: 'vendor' | 'customer';
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) auditId!: Types.ObjectId;
  @Prop({ required: true, index: { expires: 0 } }) expiresAt!: Date;
  @Prop() redeemedAt?: Date;
}
const ImpersonationTicketSchema = SchemaFactory.createForClass(ImpersonationTicket);
@Schema({ timestamps: true })
class ImpersonationAudit {
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, index: true }) adminId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) adminSessionId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, index: true }) targetId!: Types.ObjectId;
  @Prop({ required: true, enum: ['vendor', 'customer'] }) role!: 'vendor' | 'customer';
  @Prop() redeemedAt?: Date;
  @Prop({ type: MongoSchema.Types.ObjectId }) impersonatedSessionId?: Types.ObjectId;
}
const ImpersonationAuditSchema = SchemaFactory.createForClass(ImpersonationAudit);
@Schema({ timestamps: true })
class ImpersonationAction {
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, index: true }) adminId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) adminSessionId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, index: true }) targetId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) sessionId!: Types.ObjectId;
  @Prop({ required: true }) method!: string;
  @Prop({ required: true }) path!: string;
  @Prop() statusCode?: number;
}
const ImpersonationActionSchema = SchemaFactory.createForClass(ImpersonationAction);
@Injectable()
class ImpersonationActionInterceptor implements NestInterceptor {
  constructor(@InjectModel(ImpersonationAction.name) private actions: Model<ImpersonationAction>) {}
  intercept(context: ExecutionContext, next: CallHandler) {
    const req = context.switchToHttp().getRequest<{ user?: Principal; method: string; path: string }>();
    if (!req.user?.impersonatedBy || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next.handle();
    const user = req.user;
    const response = context.switchToHttp().getResponse<{ statusCode: number }>();
    // Record the attempt before allowing any mutation. Never persist request bodies or query strings.
    return defer(() => this.actions.create({ adminId: user.impersonatedBy, adminSessionId: user.impersonatorSessionId, targetId: user.id, sessionId: user.sessionId, method: req.method, path: req.path })).pipe(mergeMap(action => next.handle().pipe(
      mergeMap(value => from(this.actions.updateOne({ _id: action._id }, { $set: { statusCode: response.statusCode } }).exec().catch(() => undefined)).pipe(mergeMap(() => [value]))),
      catchError(error => from(this.actions.updateOne({ _id: action._id }, { $set: { statusCode: error instanceof HttpException ? error.getStatus() : 500 } }).exec().catch(() => undefined)).pipe(mergeMap(() => throwError(() => error)))),
    )));
  }
}
class IssueTicketDto {
  @IsMongoId() userId!: string;
  @IsIn(['vendor', 'customer']) role!: 'vendor' | 'customer';
}
class ExchangeTicketDto {
  @IsString() @Matches(/^[\w-]{43}$/) ticket!: string;
  @IsIn(['vendor', 'customer']) role!: 'vendor' | 'customer';
}
class UsersQueryDto {
  @IsOptional() @IsMongoId() before?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}
@Injectable()
class AdminOnly implements CanActivate {
  canActivate(context: ExecutionContext) {
    const user = context.switchToHttp().getRequest<{user: Principal}>().user;
    if (user?.role !== 'admin' || user.impersonatedBy) throw new ForbiddenException('Administrator access required');
    return true;
  }
}
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
@Injectable()
class ImpersonationService {
  constructor(@InjectModel(User.name) private users: Model<User>, @InjectModel(Session.name) private sessions: Model<Session>, @InjectModel(ImpersonationTicket.name) private tickets: Model<ImpersonationTicket>, @InjectModel(ImpersonationAudit.name) private audit: Model<ImpersonationAudit>, @Inject(AuthService) private auth: AuthService) {}
  async listUsers(query: UsersQueryDto) {
    const filter: Record<string, unknown> = { role: 'customer' };
    if (query.before) filter._id = { $lt: new Types.ObjectId(query.before) };
    if (query.search?.trim()) {
      const escaped = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = ['email', 'fullName', 'phone'].map(field => ({ [field]: { $regex: escaped, $options: 'i' } }));
    }
    const found = await this.users.find(filter).sort({ _id: -1 }).limit(26).select('email fullName phone suspended emailVerified phoneVerified createdAt').lean().exec();
    const page = found.slice(0, 25);
    return { users: page.map(user => ({ id: user._id.toString(), email: user.email, fullName: user.fullName, phone: user.phone, suspended: user.suspended, emailVerified: user.emailVerified, phoneVerified: user.phoneVerified, createdAt: (user as typeof user & { createdAt?: Date }).createdAt })), nextCursor: found.length > 25 ? page[page.length - 1]._id.toString() : null };
  }
  async issue(actor: Principal, dto: IssueTicketDto) {
    const target = await this.users.findOne({ _id: dto.userId, role: dto.role, suspended: { $ne: true } }).lean().exec();
    if (!target) throw new BadRequestException('Account not found or unavailable');
    const record = await this.audit.create({ adminId: actor.id, adminSessionId: actor.sessionId, targetId: target._id, role: dto.role });
    const ticket = randomBytes(32).toString('base64url');
    await this.tickets.create({ tokenHash: tokenHash(ticket), adminId: actor.id, adminSessionId: actor.sessionId, targetId: target._id, role: dto.role, auditId: record._id, expiresAt: new Date(Date.now() + 60_000) });
    return { ticket, expiresIn: 60 };
  }
  async exchange(dto: ExchangeTicketDto) {
    const ticket = await this.tickets.findOneAndUpdate({ tokenHash: tokenHash(dto.ticket), role: dto.role, redeemedAt: { $exists: false }, expiresAt: { $gt: new Date() } }, { $set: { redeemedAt: new Date() } }, { new: true }).exec();
    if (!ticket) throw new UnauthorizedException('Login link is invalid, expired or already used');
    const [admin, adminSession, target] = await Promise.all([
      this.users.findOne({ _id: ticket.adminId, role: 'admin', suspended: { $ne: true } }).lean().exec(),
      this.sessions.findOne({ _id: ticket.adminSessionId, userId: ticket.adminId, revoked: false, expiresAt: { $gt: new Date() }, impersonatedBy: { $exists: false } }).lean().exec(),
      this.users.findOne({ _id: ticket.targetId, role: ticket.role, suspended: { $ne: true } }).exec(),
    ]);
    if (!admin || !adminSession || !target) throw new UnauthorizedException('Login link is invalid, expired or already used');
    const result = await this.auth.createSession(target._id, target.email, ticket.role, { adminId: ticket.adminId, adminSessionId: ticket.adminSessionId, role: ticket.role });
    await this.audit.updateOne({ _id: ticket.auditId }, { $set: { redeemedAt: new Date(), impersonatedSessionId: result.refreshToken.split('.')[0] } });
    return result;
  }
}
@Controller('admin')
@UseGuards(AuthGuard, AdminOnly)
class AdminImpersonationController {
  constructor(@Inject(ImpersonationService) private service: ImpersonationService) {}
  @Get('users') users(@Query() query: UsersQueryDto) { return this.service.listUsers(query); }
  @Throttle({ default: { limit: 30, ttl: 60000 } }) @Post('impersonation') issue(@Req() req: {user: Principal}, @Body() dto: IssueTicketDto) { return this.service.issue(req.user, dto); }
}
@Controller('auth/impersonation')
class ImpersonationController {
  constructor(@Inject(ImpersonationService) private service: ImpersonationService) {}
  @Throttle({ default: { limit: 30, ttl: 60000 } }) @Post('exchange') exchange(@Body() dto: ExchangeTicketDto) { return this.service.exchange(dto); }
}
@Module({ imports: [AuthModule, MongooseModule.forFeature([{ name: User.name, schema: UserSchema }, { name: Session.name, schema: SessionSchema }, { name: ImpersonationTicket.name, schema: ImpersonationTicketSchema }, { name: ImpersonationAudit.name, schema: ImpersonationAuditSchema }, { name: ImpersonationAction.name, schema: ImpersonationActionSchema }])], controllers: [AdminImpersonationController, ImpersonationController], providers: [ImpersonationService, AdminOnly, { provide: APP_INTERCEPTOR, useClass: ImpersonationActionInterceptor }] })
export class ImpersonationModule {}
