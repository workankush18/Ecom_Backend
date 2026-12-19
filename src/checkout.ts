import { BadRequestException, Body, ConflictException, Controller, Get, Headers, Inject, Injectable, Module, NotFoundException, OnModuleDestroy, OnModuleInit, Param, Post, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { InjectConnection, InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Connection, Model, Schema as MongoSchema, Types } from 'mongoose';
import { Product, ProductSchema } from './catalogue';
import { readConfig } from './config';

class ItemDto {
  @IsString() @MaxLength(100) @Matches(/^[a-z0-9-]+$/) slug!: string;
  @IsOptional() @IsString() @Matches(/^[a-f0-9]{24}$/) variantId?: string;
  @IsInt() @Min(1) @Max(1000) quantity!: number;
}
class AddressDto {
  @IsString() @MinLength(1) @MaxLength(100) fullName!: string;
  @IsString() @Matches(/^[6-9]\d{9}$/) phone!: string;
  @IsString() @MinLength(1) @MaxLength(160) addressLine1!: string;
  @IsOptional() @IsString() @MaxLength(160) addressLine2?: string;
  @IsString() @MinLength(1) @MaxLength(100) city!: string;
  @IsString() @MinLength(1) @MaxLength(100) state!: string;
  @IsString() @Matches(/^[1-9]\d{5}$/) pincode!: string;
}
class CheckoutDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/) idempotencyKey!: string;
  @IsIn(['COD', 'RAZORPAY']) paymentMethod!: 'COD' | 'RAZORPAY';
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) expectedTotalPaise!: number;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ItemDto) items!: ItemDto[];
  @ValidateNested() @Type(() => AddressDto) address!: AddressDto;
}
class VerifyDto {
  @IsString() @Matches(/^pay_[A-Za-z0-9]+$/) razorpayPaymentId!: string;
  @IsString() @Matches(/^[a-fA-F0-9]{64}$/) razorpaySignature!: string;
}
@Schema({ _id: false })
class OrderOption {
  @Prop({ required: true }) name!: string;
  @Prop({ required: true }) value!: string;
}
const OptionSchema = SchemaFactory.createForClass(OrderOption);
@Schema({ _id: false })
class OrderLine {
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) productId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId }) vendorId?: Types.ObjectId;
  @Prop({ required: true }) vendorName!: string;
  @Prop({ required: true }) slug!: string;
  @Prop({ required: true }) name!: string;
  @Prop() variantId?: string;
  @Prop({ type: [OptionSchema], default: [] }) options!: OrderOption[];
  @Prop({ required: true }) quantity!: number;
  @Prop({ required: true }) unitPricePaise!: number;
}
const OrderLineSchema = SchemaFactory.createForClass(OrderLine);
@Schema({ _id: false })
class ShippingAddress {
  @Prop({ required: true }) fullName!: string;
  @Prop({ required: true }) phone!: string;
  @Prop({ required: true }) addressLine1!: string;
  @Prop() addressLine2?: string;
  @Prop({ required: true }) city!: string;
  @Prop({ required: true }) state!: string;
  @Prop({ required: true }) pincode!: string;
}
const ShippingAddressSchema = SchemaFactory.createForClass(ShippingAddress);
@Schema({ timestamps: true })
export class Order {
  @Prop({ required: true, unique: true, select: false }) accessHash!: string;
  @Prop({ required: true, select: false }) requestHash!: string;
  @Prop({ required: true, enum: ['COD', 'RAZORPAY'] }) paymentMethod!: string;
  @Prop({ required: true, enum: ['CONFIRMED', 'AWAITING_PAYMENT', 'EXPIRED', 'PAYMENT_REVIEW'] }) status!: string;
  @Prop({ required: true, enum: ['UNPAID', 'PENDING', 'PAID'] }) paymentStatus!: string;
  @Prop({ type: [OrderLineSchema], required: true }) lines!: OrderLine[];
  @Prop({ type: ShippingAddressSchema, required: true }) address!: ShippingAddress;
  @Prop({ required: true }) subtotalPaise!: number;
  @Prop({ required: true }) deliveryFeePaise!: number;
  @Prop({ required: true }) totalPaise!: number;
  @Prop({ required: true }) taxMode!: string;
  @Prop({ default: 'INR' }) currency!: string;
  @Prop({ index: true, sparse: true, unique: true }) gatewayOrderId?: string;
  @Prop({ index: true, sparse: true, unique: true }) gatewayPaymentId?: string;
  @Prop() gatewayCreatingUntil?: Date;
  @Prop() expiresAt?: Date;
  @Prop() inventoryReleasedAt?: Date;
  @Prop({ default: false }) inventoryReviewRequired!: boolean;
}
export const OrderSchema = SchemaFactory.createForClass(Order);
@Schema({ timestamps: true })
class WebhookEvent {
  @Prop({ required: true, unique: true }) eventId!: string;
}
const WebhookEventSchema = SchemaFactory.createForClass(WebhookEvent);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const isValidToken = (s?: string): s is string => !!s && /^[A-Za-z0-9_-]{43}$/.test(s);
function matchSignature(data: string | Buffer, received: string, secret: string) {
  if (!/^[a-fA-F0-9]{64}$/.test(received)) return false;
  const expected = createHmac('sha256', secret).update(data).digest();
  const actual = Buffer.from(received, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
@Injectable()
class CheckoutService implements OnModuleInit, OnModuleDestroy {
  private config = readConfig();
  private timer?: NodeJS.Timeout;
  constructor(@InjectConnection() private db: Connection, @InjectModel(Product.name) private products: Model<Product>, @InjectModel(Order.name) private orders: Model<Order>, @InjectModel(WebhookEvent.name) private events: Model<WebhookEvent>) {}
  onModuleInit() { this.timer = setInterval(() => { void this.releaseExpired().catch(() => undefined); }, 60000); this.timer.unref(); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  options() {
    const checkoutEnabled = this.config.CHECKOUT_DELIVERY_FEE_PAISE !== undefined && !!this.config.CHECKOUT_TAX_MODE;
    return { checkoutEnabled, codEnabled: checkoutEnabled && this.config.CHECKOUT_COD_ENABLED === 'true', razorpayEnabled: checkoutEnabled && this.config.PAYMENT_PROVIDER === 'razorpay', deliveryFeePaise: this.config.CHECKOUT_DELIVERY_FEE_PAISE ?? null, taxMode: this.config.CHECKOUT_TAX_MODE ?? null };
  }
  private requestHash(dto: CheckoutDto) {
    const address = Object.fromEntries(Object.entries(dto.address).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
    return sha(JSON.stringify({ paymentMethod: dto.paymentMethod, expectedTotalPaise: dto.expectedTotalPaise, items: dto.items.map(item => ({ slug: item.slug, variantId: item.variantId ?? null, quantity: item.quantity })), address }));
  }
  private view(order: Order & { _id: Types.ObjectId }) {
    return { id: order._id.toString(), status: order.status, paymentStatus: order.paymentStatus, paymentMethod: order.paymentMethod, subtotalPaise: order.subtotalPaise, deliveryFeePaise: order.deliveryFeePaise, totalPaise: order.totalPaise, currency: order.currency, expiresAt: order.expiresAt ?? null, ...(order.gatewayOrderId && order.status === 'AWAITING_PAYMENT' ? { razorpay: { keyId: this.config.RAZORPAY_KEY_ID, orderId: order.gatewayOrderId, amount: order.totalPaise, currency: order.currency } } : {}) };
  }
  private async byToken(id: string, token?: string) {
    if (!Types.ObjectId.isValid(id) || !isValidToken(token)) throw new NotFoundException('Order not found');
    const order = await this.orders.findOne({ _id: id, accessHash: sha(token) }).lean().exec();
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }
  private async api(path: string, method: 'GET' | 'POST', body?: object): Promise<any> {
    const auth = Buffer.from(`${this.config.RAZORPAY_KEY_ID}:${this.config.RAZORPAY_KEY_SECRET}`).toString('base64');
    let response: Response;
    try { response = await fetch(`https://api.razorpay.com/v1${path}`, { method, headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000) }); }
    catch { throw new ServiceUnavailableException('Payment service is unavailable. Please retry.'); }
    if (!response.ok) throw new ServiceUnavailableException('Payment service is unavailable. Please retry.');
    try { return await response.json(); } catch { throw new ServiceUnavailableException('Invalid payment service response'); }
  }
  async create(dto: CheckoutDto) {
    const options = this.options();
    if (!options.checkoutEnabled || (dto.paymentMethod === 'COD' && !options.codEnabled) || (dto.paymentMethod === 'RAZORPAY' && !options.razorpayEnabled)) throw new ServiceUnavailableException('This payment option is unavailable');
    if (!dto.address || Object.values(dto.address).some(value => typeof value === 'string' && !value.trim())) throw new BadRequestException('Complete your delivery address');
    if (new Set(dto.items.map(i => `${i.slug}:${i.variantId ?? ''}`)).size !== dto.items.length) throw new BadRequestException('Duplicate cart items');
    const accessHash = sha(dto.idempotencyKey), requestHash = this.requestHash(dto);
    let order = await this.orders.findOne({ accessHash }).select('+requestHash').lean().exec();
    if (order && order.requestHash !== requestHash) throw new ConflictException('Checkout token already used with different details');
    if (!order) {
      const session = await this.db.startSession();
      try {
        await session.withTransaction(async () => {
          const lines: OrderLine[] = [];
          for (const item of dto.items) {
            const product = await this.products.findOne({ slug: item.slug, published: true }).session(session).lean().exec();
            const variant = product?.variants?.find(v => v.id === item.variantId);
            if (!product || (product.variants?.length ? !variant : !!item.variantId)) throw new ConflictException('An item is no longer available');
            const unitPricePaise = variant?.pricePaise ?? product.pricePaise, stock = variant?.stock ?? product.stock;
            if (!Number.isSafeInteger(unitPricePaise) || unitPricePaise < 0 || !Number.isSafeInteger(stock) || stock < item.quantity) throw new ConflictException('Insufficient stock');
            const query: Record<string, unknown> = { _id: product._id, published: true };
            const hold = dto.paymentMethod === 'RAZORPAY' ? 1 : 0;
            const update = variant ? { $inc: { 'variants.$.stock': -item.quantity, stock: -item.quantity, checkoutReservations: hold, inventoryVersion: 1 } } : { $inc: { stock: -item.quantity, checkoutReservations: hold, inventoryVersion: 1 } };
            if (variant) query.variants = { $elemMatch: { id: variant.id, stock: { $gte: item.quantity }, pricePaise: unitPricePaise } };
            else { query.stock = { $gte: item.quantity }; query.pricePaise = unitPricePaise; query.$or = [{ variants: { $exists: false } }, { variants: { $size: 0 } }]; }
            const result = await this.products.updateOne(query, update, { session });
            if (!result.modifiedCount) throw new ConflictException('Product changed or insufficient stock');
            lines.push({ productId: product._id, vendorId: product.vendorId, vendorName: product.vendorName, slug: product.slug, name: product.name, variantId: variant?.id, options: variant?.options ?? [], quantity: item.quantity, unitPricePaise });
          }
          const subtotalPaise = lines.reduce((total, line) => total + line.quantity * line.unitPricePaise, 0), deliveryFeePaise = this.config.CHECKOUT_DELIVERY_FEE_PAISE!;
          const totalPaise = subtotalPaise + deliveryFeePaise;
          if (!Number.isSafeInteger(totalPaise) || totalPaise < 0 || (dto.paymentMethod === 'RAZORPAY' && totalPaise < 100)) throw new BadRequestException('Invalid order amount');
          if (totalPaise !== dto.expectedTotalPaise) throw new ConflictException('Price or delivery charge changed. Review your cart and try again.');
          const address = Object.fromEntries(Object.entries(dto.address).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
          const created = await this.orders.create([{ accessHash, requestHash, paymentMethod: dto.paymentMethod, status: dto.paymentMethod === 'COD' ? 'CONFIRMED' : 'AWAITING_PAYMENT', paymentStatus: dto.paymentMethod === 'COD' ? 'UNPAID' : 'PENDING', lines, address, subtotalPaise, deliveryFeePaise, totalPaise, currency: 'INR', taxMode: this.config.CHECKOUT_TAX_MODE, ...(dto.paymentMethod === 'RAZORPAY' ? { expiresAt: new Date(Date.now() + 20 * 60000) } : {}) }], { session });
          order = created[0].toObject();
        });
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
          order = await this.orders.findOne({ accessHash }).select('+requestHash').lean().exec();
          if (!order || order.requestHash !== requestHash) throw new ConflictException('Checkout token already used with different details');
        } else throw error;
      } finally { await session.endSession(); }
    }
    if (!order) throw new ServiceUnavailableException('Unable to place order');
    if (order.status === 'AWAITING_PAYMENT' && order.expiresAt && order.expiresAt <= new Date()) { await this.release(order._id); return this.view((await this.orders.findById(order._id).lean().exec())!); }
    if (order.paymentMethod === 'RAZORPAY' && order.status === 'AWAITING_PAYMENT' && !order.gatewayOrderId) {
      // A short-lived claim prevents parallel requests from returning different gateway orders.
      const claim = await this.orders.findOneAndUpdate({ _id: order._id, status: 'AWAITING_PAYMENT', gatewayOrderId: { $exists: false }, $or: [{ gatewayCreatingUntil: { $exists: false } }, { gatewayCreatingUntil: { $lt: new Date() } }] }, { $set: { gatewayCreatingUntil: new Date(Date.now() + 30000) } }, { new: true }).lean().exec();
      if (!claim) throw new ServiceUnavailableException('Payment is being prepared. Please retry.');
      try {
        const gateway = await this.api('/orders', 'POST', { amount: claim.totalPaise, currency: 'INR', receipt: claim._id.toString() });
        if (!/^order_[A-Za-z0-9]+$/.test(gateway.id) || gateway.amount !== claim.totalPaise || gateway.currency !== 'INR') throw new ServiceUnavailableException('Invalid payment service response');
        order = await this.orders.findOneAndUpdate({ _id: claim._id, status: 'AWAITING_PAYMENT', gatewayOrderId: { $exists: false } }, { $set: { gatewayOrderId: gateway.id }, $unset: { gatewayCreatingUntil: 1 } }, { new: true }).lean().exec();
        if (!order) throw new ConflictException('Order is no longer available for payment');
      } catch (error) { await this.orders.updateOne({ _id: claim._id, gatewayOrderId: { $exists: false } }, { $unset: { gatewayCreatingUntil: 1 } }); throw error; }
    }
    return this.view(order);
  }
  async getByToken(token?: string) {
    if (!isValidToken(token)) throw new NotFoundException('Order not found');
    const order = await this.orders.findOne({ accessHash: sha(token) }).lean().exec();
    if (!order) throw new NotFoundException('Order not found');
    return this.get(order._id.toString(), token);
  }
  async get(id: string, token?: string) {
    const order = await this.byToken(id, token);
    if (order.status === 'AWAITING_PAYMENT' && order.expiresAt && order.expiresAt <= new Date()) { await this.release(order._id); return this.view(await this.byToken(id, token)); }
    return this.view(order);
  }
  private async captured(order: Order & { _id: Types.ObjectId }, paymentId: string) {
    const payment = await this.api(`/payments/${encodeURIComponent(paymentId)}`, 'GET');
    if (payment.id !== paymentId || payment.order_id !== order.gatewayOrderId || payment.amount !== order.totalPaise || payment.currency !== order.currency) throw new ConflictException('Payment does not match the order');
    return payment.status === 'captured';
  }
  private async markPaid(order: Order & { _id: Types.ObjectId }, paymentId: string) {
    const session = await this.db.startSession();
    try { await session.withTransaction(async () => {
      const current = await this.orders.findById(order._id).session(session).lean().exec();
      if (!current) throw new NotFoundException('Order not found');
      if (current.gatewayPaymentId && current.gatewayPaymentId !== paymentId) throw new ConflictException('Order already has a payment');
      if (current.paymentStatus === 'PAID') return;
      if (current.status === 'AWAITING_PAYMENT') {
        await this.orders.updateOne({ _id: current._id, status: 'AWAITING_PAYMENT', paymentStatus: 'PENDING' }, { $set: { status: 'CONFIRMED', paymentStatus: 'PAID', gatewayPaymentId: paymentId } }, { session });
        for (const line of current.lines) {
          const result = await this.products.updateOne({ _id: line.productId, checkoutReservations: { $gte: 1 } }, { $inc: { checkoutReservations: -1 } }, { session });
          if (!result.modifiedCount) throw new ConflictException('Inventory requires review');
        }
      } else if (current.status === 'EXPIRED') {
        await this.orders.updateOne({ _id: current._id, status: 'EXPIRED', paymentStatus: 'PENDING' }, { $set: { status: 'PAYMENT_REVIEW', paymentStatus: 'PAID', gatewayPaymentId: paymentId } }, { session });
      }
    }); } finally { await session.endSession(); }
  }
  async verify(id: string, token: string | undefined, dto: VerifyDto) {
    const order = await this.byToken(id, token);
    if (order.paymentMethod !== 'RAZORPAY' || !order.gatewayOrderId || !this.config.RAZORPAY_KEY_SECRET) throw new ConflictException('Payment unavailable');
    if (!matchSignature(`${order.gatewayOrderId}|${dto.razorpayPaymentId}`, dto.razorpaySignature, this.config.RAZORPAY_KEY_SECRET)) throw new UnauthorizedException('Invalid payment verification');
    if (await this.captured(order, dto.razorpayPaymentId)) await this.markPaid(order, dto.razorpayPaymentId);
    return this.view(await this.byToken(id, token));
  }
  async webhook(raw: Buffer | undefined, signature?: string, eventId?: string) {
    if (this.config.PAYMENT_PROVIDER !== 'razorpay' || !this.config.RAZORPAY_WEBHOOK_SECRET) throw new ServiceUnavailableException('Payment service unavailable');
    if (!raw || !signature || !matchSignature(raw, signature, this.config.RAZORPAY_WEBHOOK_SECRET)) throw new UnauthorizedException('Invalid webhook signature');
    if (!eventId || eventId.length > 128 || !/^[A-Za-z0-9_-]+$/.test(eventId)) throw new BadRequestException('Invalid event identifier');
    let payload: any; try { payload = JSON.parse(raw.toString('utf8')); } catch { throw new BadRequestException('Invalid event'); }
    if (await this.events.exists({ eventId })) return { received: true };
    if (payload.event === 'payment.captured' || payload.event === 'order.paid') {
      const paymentId = payload.payload?.payment?.entity?.id;
      const gatewayOrderId = payload.payload?.payment?.entity?.order_id;
      if (!/^pay_[A-Za-z0-9]+$/.test(paymentId ?? '') || !/^order_[A-Za-z0-9]+$/.test(gatewayOrderId ?? '')) throw new BadRequestException('Invalid payment event');
      const order = await this.orders.findOne({ gatewayOrderId }).lean().exec();
      if (order && await this.captured(order, paymentId)) await this.markPaid(order, paymentId);
      else if (order) throw new ServiceUnavailableException('Payment capture not yet confirmed');
    }
    try { await this.events.create({ eventId }); } catch (error) { if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 11000)) throw error; }
    return { received: true };
  }
  private async release(id: Types.ObjectId) {
    const session = await this.db.startSession();
    try { await session.withTransaction(async () => {
      const order = await this.orders.findOneAndUpdate({ _id: id, status: 'AWAITING_PAYMENT', expiresAt: { $lte: new Date() }, paymentStatus: 'PENDING' }, { $set: { status: 'EXPIRED', inventoryReleasedAt: new Date() } }, { session, new: true }).lean().exec();
      if (!order) return;
      let missing = false;
      for (const line of order.lines) {
        const result = line.variantId
          ? await this.products.updateOne({ _id: line.productId, 'variants.id': line.variantId }, { $inc: { 'variants.$.stock': line.quantity, stock: line.quantity, checkoutReservations: -1, inventoryVersion: 1 } }, { session })
          : await this.products.updateOne({ _id: line.productId, $or: [{ variants: { $exists: false } }, { variants: { $size: 0 } }] }, { $inc: { stock: line.quantity, checkoutReservations: -1, inventoryVersion: 1 } }, { session });
        if (!result.modifiedCount) {
          missing = true;
          await this.products.updateOne({ _id: line.productId, checkoutReservations: { $gte: 1 } }, { $inc: { checkoutReservations: -1 } }, { session });
        }
      }
      if (missing) await this.orders.updateOne({ _id: id }, { $set: { inventoryReviewRequired: true } }, { session });
    }); } finally { await session.endSession(); }
  }
  private async releaseExpired() { const rows = await this.orders.find({ status: 'AWAITING_PAYMENT', expiresAt: { $lte: new Date() } }).select('_id').limit(100).lean().exec(); for (const row of rows) await this.release(row._id); }
}
@Controller('checkout')
class CheckoutController {
  constructor(@Inject(CheckoutService) private checkout: CheckoutService) {}
  @Get('config') config() { return this.checkout.options(); }
  @Post('orders') create(@Body() dto: CheckoutDto) { return this.checkout.create(dto); }
  @Get('orders/by-token') byToken(@Headers('x-checkout-token') token?: string) { return this.checkout.getByToken(token); }
  @Get('orders/:id') get(@Param('id') id: string, @Headers('x-checkout-token') token?: string) { return this.checkout.get(id, token); }
  @Post('orders/:id/verify') verify(@Param('id') id: string, @Headers('x-checkout-token') token: string | undefined, @Body() dto: VerifyDto) { return this.checkout.verify(id, token, dto); }
  @SkipThrottle() @Post('webhook/razorpay') webhook(@Req() req: { rawBody?: Buffer }, @Headers('x-razorpay-signature') signature?: string, @Headers('x-razorpay-event-id') eventId?: string) { return this.checkout.webhook(req.rawBody, signature, eventId); }
}
@Module({ imports: [MongooseModule.forFeature([{ name: Product.name, schema: ProductSchema }, { name: Order.name, schema: OrderSchema }, { name: WebhookEvent.name, schema: WebhookEventSchema }])], controllers: [CheckoutController], providers: [CheckoutService] })
export class CheckoutModule {}
