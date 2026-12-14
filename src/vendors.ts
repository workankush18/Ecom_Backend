import { Body, CanActivate, ConflictException, Controller, ExecutionContext, ForbiddenException, Get, Inject, Injectable, Module, NotFoundException, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { InjectConnection, InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { hash } from 'bcryptjs';
import { Connection, Model, Schema as MongoSchema, Types } from 'mongoose';
import { AuthGuard, AuthModule, Principal } from './auth/auth';
import { User, UserSchema } from './auth/models';

@Schema({ timestamps: true })
export class VendorApplication {
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, ref: User.name, unique: true, index: true }) userId!: Types.ObjectId;
  @Prop({ required: true, maxlength: 120 }) businessName!: string;
  @Prop({ required: true, enum: ['SUBMITTED', 'APPROVED', 'REJECTED'], default: 'SUBMITTED', index: true }) status!: string;
}
export const VendorApplicationSchema = SchemaFactory.createForClass(VendorApplication);
class ApplyDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(12) @MaxLength(72) password!: string;
  @IsString() @MinLength(2) @MaxLength(120) businessName!: string;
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
  constructor(@InjectConnection() private connection: Connection, @InjectModel(User.name) private users: Model<User>, @InjectModel(VendorApplication.name) private applications: Model<VendorApplication>) {}
  async apply(dto: ApplyDto) {
    const name = dto.businessName.trim();
    if (name.length < 2 || Buffer.byteLength(dto.password) > 72) throw new ConflictException('Invalid application');
    const passwordHash = await hash(dto.password, 12);
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const [user] = await this.users.create([{ email: dto.email.trim().toLowerCase(), passwordHash, role: 'vendor' }], { session });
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
@Module({ imports: [AuthModule, MongooseModule.forFeature([{ name: User.name, schema: UserSchema }, { name: VendorApplication.name, schema: VendorApplicationSchema }])], controllers: [VendorController, AdminVendorController, AdminVendorManagementController], providers: [VendorService, AdminGuard] })
export class VendorsModule {}
