import { BadRequestException, Controller, ForbiddenException, Get, Inject, Injectable, Module, Query, Req, UseGuards } from '@nestjs/common';
import { InjectModel, MongooseModule } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuthGuard, AuthModule, Principal } from './auth/auth';
import { AdminGuard } from './vendors';
import { Order, OrderSchema } from './checkout';

type OrderRow = Order & { _id: Types.ObjectId; createdAt: Date };

@Injectable()
class MerchantOrdersService {
  constructor(@InjectModel(Order.name) private readonly orders: Model<Order>) {}

  async list(principal: Principal, before?: string, admin = false) {
    if (before !== undefined && !/^[a-f\d]{24}$/i.test(before)) throw new BadRequestException('Invalid order cursor');
    if (!admin && principal.role !== 'vendor') throw new ForbiddenException('Vendor access required');
    const confirmed = { status: 'CONFIRMED', $or: [{ paymentMethod: 'COD', paymentStatus: 'UNPAID' }, { paymentMethod: 'RAZORPAY', paymentStatus: 'PAID' }] };
    const filter = admin
      ? { $or: [confirmed, { status: 'PAYMENT_REVIEW' }, { status: 'EXPIRED', inventoryReviewRequired: true }] }
      : { ...confirmed, 'lines.vendorId': new Types.ObjectId(principal.id) };
    const rows = await this.orders.find({ ...filter, ...(before ? { _id: { $lt: new Types.ObjectId(before) } } : {}) })
      .sort({ _id: -1 }).limit(21).lean<OrderRow[]>().exec();
    const items = rows.slice(0, 20);
    return {
      orders: items.map(order => {
        const lines = admin ? order.lines : order.lines.filter(line => line.vendorId?.toString() === principal.id);
        const address = order.address;
        return {
          id: order._id.toString(), createdAt: order.createdAt, status: order.status, paymentStatus: order.paymentStatus, paymentMethod: order.paymentMethod,
          ...(admin ? { totalPaise: order.totalPaise, inventoryReviewRequired: order.inventoryReviewRequired } : {}),
          lines: lines.map(line => ({ name: line.name, ...(admin ? { vendorName: line.vendorName } : {}), quantity: line.quantity, unitPricePaise: line.unitPricePaise, options: line.options ?? [] })),
          addressLines: [address.fullName, address.phone, address.addressLine1, address.addressLine2, `${address.city}, ${address.state} ${address.pincode}`].filter((value): value is string => !!value),
        };
      }),
      nextCursor: rows.length > 20 ? items[items.length - 1]._id.toString() : null,
    };
  }
}

@Controller('admin/orders')
@UseGuards(AuthGuard, AdminGuard)
class AdminOrdersController {
  constructor(@Inject(MerchantOrdersService) private readonly orders: MerchantOrdersService) {}
  @Get() list(@Req() req: { user: Principal }, @Query('before') before?: string) { return this.orders.list(req.user, before, true); }
}

@Controller('vendor/orders')
@UseGuards(AuthGuard)
class VendorOrdersController {
  constructor(@Inject(MerchantOrdersService) private readonly orders: MerchantOrdersService) {}
  @Get() list(@Req() req: { user: Principal }, @Query('before') before?: string) { return this.orders.list(req.user, before); }
}

@Module({ imports: [AuthModule, MongooseModule.forFeature([{ name: Order.name, schema: OrderSchema }])], controllers: [AdminOrdersController, VendorOrdersController], providers: [MerchantOrdersService, AdminGuard] })
export class MerchantOrdersModule {}
