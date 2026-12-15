import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, Injectable, Module, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { InjectConnection, InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsMongoId, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested, ValidateIf } from 'class-validator';
import { Type } from 'class-transformer';
import { randomBytes } from 'node:crypto';
import { Connection, Model, Schema as MongoSchema, Types } from 'mongoose';
import { AuthGuard, AuthModule, Principal } from './auth/auth';
import { AdminGuard, VendorApplication, VendorApplicationSchema } from './vendors';
import { Category, CategorySchema } from './categories';
import { Media, MediaSchema } from './media';

@Schema({ _id: false })
class ProductRevision {
  @Prop({ required: true }) id!: string;
  @Prop({ required: true, maxlength: 120 }) name!: string;
  @Prop({ required: true, maxlength: 2000 }) description!: string;
  @Prop({ required: true, min: 0 }) pricePaise!: number;
}
const ProductRevisionSchema = SchemaFactory.createForClass(ProductRevision);
@Schema({ timestamps: true })
class Product {
  @Prop({ required: true, unique: true, index: true }) slug!: string;
  @Prop({ required: true, maxlength: 120 }) name!: string;
  @Prop({ required: true, maxlength: 2000 }) description!: string;
  @Prop({ required: true, min: 0 }) pricePaise!: number;
  @Prop({ required: true }) vendorName!: string;
  @Prop({ type: MongoSchema.Types.ObjectId, ref: 'User', index: true }) vendorId?: Types.ObjectId;
  @Prop({ min: 0, default: 0 }) stock!: number;
  @Prop({ enum: ['DRAFT', 'PENDING_APPROVAL', 'PUBLISHED', 'REJECTED'], index: true }) status?: string;
  @Prop() imageUrl?: string;
  @Prop({ default: false }) imageIsIllustration?: boolean;
  @Prop() demoReference?: string;
  @Prop({ type: MongoSchema.Types.ObjectId, ref: 'Category', index: true }) categoryId?: Types.ObjectId;
  @Prop({ default: false, index: true }) published!: boolean;
  @Prop({ type: ProductRevisionSchema }) pendingRevision?: ProductRevision;
}
const ProductSchema = SchemaFactory.createForClass(Product);
@Schema({ timestamps: true })
class ProductReviewAudit {
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, index: true }) productId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) actorId!: Types.ObjectId;
  @Prop({ required: true, enum: ['PUBLISHED', 'REJECTED', 'REVISION_PUBLISHED', 'REVISION_REJECTED'] }) decision!: string;
}
const ProductReviewAuditSchema = SchemaFactory.createForClass(ProductReviewAudit);
class CreateProductDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsString() @MinLength(2) @MaxLength(2000) description!: string;
  @IsInt() @Min(0) @Max(100000000) pricePaise!: number;
  @IsInt() @Min(0) @Max(1000000) stock!: number;
  @IsOptional() @IsMongoId() categoryId?: string;
  @IsOptional() @IsString() @MaxLength(160) @Matches(/^\/images\/demo\/[a-z0-9-]+\.png$/) imageUrl?: string;
  @IsOptional() @IsBoolean() saveAsDraft?: boolean;
}
class ProductMediaDto {
  @ValidateIf((_object, value) => value !== null) @IsMongoId() mediaId!: string | null;
}
class CartItemDto {
  @IsString() @MaxLength(100) @Matches(/^[a-z0-9-]+$/) slug!: string;
  @IsInt() @Min(1) @Max(1000) quantity!: number;
}
class QuoteCartDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => CartItemDto) items!: CartItemDto[];
}
type AuthenticatedRequest = { user: Principal };
// Development seed references are persisted for reconciliation but are not product copy.
const demoMarker = /\[marketplace-seed:[a-fA-F0-9]{12}:\d+\]/g;
function extractDemoReference(description: string) {
  return description.match(demoMarker)?.[0];
}
function displayDescription(description: string) {
  return extractDemoReference(description) ? description.replace(demoMarker, '').trim() : description;
}
@Injectable()
class CatalogueService {
  constructor(@InjectConnection() private readonly connection: Connection, @InjectModel(Product.name) private readonly products: Model<Product>, @InjectModel(VendorApplication.name) private readonly applications: Model<VendorApplication>, @InjectModel(ProductReviewAudit.name) private readonly reviews: Model<ProductReviewAudit>, @InjectModel(Category.name) private readonly categories: Model<Category>, @InjectModel(Media.name) private readonly media: Model<Media>) {}
  private publicProduct(product: Product) {
    const { slug, name, description, pricePaise, vendorName, imageUrl, imageIsIllustration, stock, categoryId } = product;
    return { slug, name, description: displayDescription(description), pricePaise, vendorName, imageUrl, imageIsIllustration: imageIsIllustration ?? false, categoryId: categoryId?.toString(), stock: stock ?? 0 };
  }
  async list(categoryId?: string) {
    if (categoryId && !Types.ObjectId.isValid(categoryId)) throw new BadRequestException('Invalid category');
    const products = await this.products.find({ published: true, ...(categoryId ? { categoryId: new Types.ObjectId(categoryId) } : {}) }).sort({ createdAt: -1 }).limit(50).lean().exec();
    return products.map(product => this.publicProduct(product));
  }
  async find(slug: string) {
    const product = await this.products.findOne({ slug, published: true }).lean().exec();
    return product ? this.publicProduct(product) : null;
  }
  async quote(items: CartItemDto[]) {
    const slugs = items.map(item => item.slug);
    if (new Set(slugs).size !== slugs.length) throw new BadRequestException('Duplicate cart items');
    const products = await this.products.find({ slug: { $in: slugs }, published: true }).lean().exec();
    const bySlug = new Map(products.map(product => [product.slug, product]));
    const lines = items.map(item => {
      const product = bySlug.get(item.slug);
      if (!product || !Number.isSafeInteger(product.pricePaise) || product.pricePaise < 0 || !Number.isSafeInteger(product.stock) || product.stock < 0) return { slug: item.slug, quantity: item.quantity, status: 'UNAVAILABLE' as const, product: null };
      return { slug: item.slug, quantity: item.quantity, status: item.quantity <= product.stock ? 'AVAILABLE' as const : 'INSUFFICIENT_STOCK' as const, product: this.publicProduct(product) };
    });
    const subtotalPaise = lines.every(line => line.status === 'AVAILABLE') ? lines.reduce((sum, line) => sum + line.product!.pricePaise * line.quantity, 0) : null;
    if (subtotalPaise !== null && !Number.isSafeInteger(subtotalPaise)) throw new BadRequestException('Cart total exceeds supported amount');
    return { lines, subtotalPaise };
  }
  async create(user: Principal, dto: CreateProductDto) {
    if (user.role !== 'vendor') throw new ForbiddenException('Vendor access required');
    const application = await this.applications.findOne({ userId: user.id, status: 'APPROVED' }).lean().exec();
    if (!application) throw new ForbiddenException('An approved vendor application is required');
    const name = dto.name.trim();
    const description = dto.description.trim();
    if (name.length < 2 || description.length < 2) throw new ConflictException('Name and description are required');
    if (dto.categoryId && !await this.categories.exists({ _id: dto.categoryId })) throw new BadRequestException('Category not found');
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'product';
    const product = await this.products.create({ name, description, demoReference: extractDemoReference(description), pricePaise: dto.pricePaise, stock: dto.stock, imageUrl: dto.imageUrl, categoryId: dto.categoryId, slug: `${base}-${randomBytes(6).toString('hex')}`, vendorName: application.businessName, vendorId: user.id, status: dto.saveAsDraft ? 'DRAFT' : 'PENDING_APPROVAL', published: false });
    return { id: product.id, slug: product.slug, name: product.name, status: product.status };
  }
  async own(user: Principal) {
    if (user.role !== 'vendor') throw new ForbiddenException('Vendor access required');
    const products = await this.products.find({ vendorId: user.id }).sort({ createdAt: -1 }).limit(100).lean().exec();
    return products.map(p => ({ id: p._id.toString(), slug: p.slug, name: p.name, description: displayDescription(p.description), demoReference: p.demoReference ?? extractDemoReference(p.description), pricePaise: p.pricePaise, stock: p.stock, status: p.status, imageUrl: p.imageUrl, categoryId: p.categoryId?.toString(), revisionPending: Boolean(p.pendingRevision) }));
  }
  async revise(user: Principal, id: string, dto: CreateProductDto) {
    if (user.role !== 'vendor') throw new ForbiddenException('Vendor access required');
    if (dto.categoryId !== undefined || dto.imageUrl !== undefined) throw new BadRequestException('Changing category or image during revision is not supported');
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Product not found');
    const application = await this.applications.findOne({ userId: user.id, status: 'APPROVED' }).lean().exec();
    if (!application) throw new ForbiddenException('An approved vendor application is required');
    const name = dto.name.trim();
    const description = dto.description.trim();
    if (name.length < 2 || description.length < 2) throw new ConflictException('Name and description are required');
    const existing = await this.products.findOne({ _id: id, vendorId: user.id }).lean().exec();
    if (!existing) throw new NotFoundException('Product not found or not available for revision');
    const reference = existing.demoReference ?? extractDemoReference(existing.description);
    // Published content remains live while a draft revision is reviewed. Stock is operational
    // data and updates immediately; approval never overwrites subsequent stock changes.
    const live = dto.saveAsDraft ? null : await this.products.findOneAndUpdate(
      { _id: id, vendorId: user.id, status: 'PUBLISHED', pendingRevision: null },
      { $set: { pendingRevision: { id: randomBytes(12).toString('hex'), name, description, pricePaise: dto.pricePaise }, stock: dto.stock } },
      { new: true },
    ).lean().exec();
    if (live) return { id: live._id.toString(), slug: live.slug, name, status: 'PENDING_APPROVAL', revisionPending: true };
    const product = await this.products.findOneAndUpdate(
      { _id: id, vendorId: user.id, status: { $in: ['REJECTED', 'DRAFT'] } },
      { $set: { name, description, ...(reference ? { demoReference: reference } : {}), pricePaise: dto.pricePaise, stock: dto.stock, status: dto.saveAsDraft ? 'DRAFT' : 'PENDING_APPROVAL', published: false } },
      { new: true },
    ).lean().exec();
    if (!product) throw new NotFoundException('Product not found or not available for revision');
    return { id: product._id.toString(), slug: product.slug, name: product.name, status: product.status };
  }
  async reviewList() {
    const products = await this.products.find({ $or: [{ status: 'PENDING_APPROVAL' }, { status: 'PUBLISHED', pendingRevision: { $ne: null } }] }).sort({ updatedAt: 1 }).limit(100).lean().exec();
    return products.map(p => ({ id: p._id.toString(), slug: p.slug, name: p.pendingRevision?.name ?? p.name, description: displayDescription(p.pendingRevision?.description ?? p.description), pricePaise: p.pendingRevision?.pricePaise ?? p.pricePaise, stock: p.stock, vendorName: p.vendorName, isRevision: Boolean(p.pendingRevision) }));
  }
  async adminList() {
    const limit = 100;
    const products = await this.products.find().sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean().exec();
    return {
      items: products.slice(0, limit).map(p => ({ id: p._id.toString(), slug: p.slug, name: p.name, description: displayDescription(p.description), pricePaise: p.pricePaise, stock: p.stock, status: p.status ?? null, published: p.published, imageUrl: p.imageUrl, categoryId: p.categoryId?.toString(), vendorName: p.vendorName, revisionPending: Boolean(p.pendingRevision) })),
      limit,
      truncated: products.length > limit,
    };
  }
  async setMedia(id: string, dto: ProductMediaDto) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Product not found');
    let imageUrl: string | undefined;
    let imageIsIllustration = false;
    if (dto.mediaId) {
      const item = await this.media.findOne({ _id: dto.mediaId, folder: 'products', isPublic: true, mime: { $in: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] } }).lean().exec();
      if (!item) throw new BadRequestException('Select an uploaded product image');
      imageUrl = `/api/v1/media/${item._id.toString()}`;
      imageIsIllustration = item.isIllustration ?? false;
    }
    const product = await this.products.findByIdAndUpdate(id, imageUrl ? { $set: { imageUrl, imageIsIllustration } } : { $unset: { imageUrl: 1, imageIsIllustration: 1 } }, { new: true }).lean().exec();
    if (!product) throw new NotFoundException('Product not found');
    return { id: product._id.toString(), imageUrl: product.imageUrl ?? null };
  }
  async decide(id: string, approve: boolean, actor: Principal) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Product not found');
    const session = await this.connection.startSession();
    try {
      return await session.withTransaction(async () => {
        const candidate = await this.products.findById(id).session(session).lean().exec();
        const revision = candidate?.status === 'PUBLISHED' ? candidate.pendingRevision : undefined;
        const status = approve ? 'PUBLISHED' : 'REJECTED';
        const reference = candidate?.demoReference ?? (candidate ? extractDemoReference(candidate.description) : undefined);
        const product = revision
          ? await this.products.findOneAndUpdate({ _id: id, status: 'PUBLISHED', 'pendingRevision.id': revision.id }, { ...(approve ? { $set: { name: revision.name, description: revision.description, pricePaise: revision.pricePaise, ...(reference ? { demoReference: reference } : {}) } } : {}), $unset: { pendingRevision: 1 } }, { new: true, session }).lean().exec()
          : await this.products.findOneAndUpdate({ _id: id, status: 'PENDING_APPROVAL' }, { $set: { status, published: approve } }, { new: true, session }).lean().exec();
        if (!product) throw new ConflictException('Product not found or already reviewed');
        await this.reviews.create([{ productId: product._id, actorId: actor.id, decision: revision ? (approve ? 'REVISION_PUBLISHED' : 'REVISION_REJECTED') : status }], { session });
        return { id: product._id.toString(), status: product.status };
      });
    } finally { await session.endSession(); }
  }
}
@Controller('products')
class CatalogueController {
  constructor(@Inject(CatalogueService) private catalogue: CatalogueService) {}
  @Get() list(@Query('categoryId') categoryId?: string) { return this.catalogue.list(categoryId); }
  @Get(':slug') async find(@Param('slug') slug: string) {
    const product = await this.catalogue.find(slug);
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }
}
@Controller('cart')
class CartController {
  constructor(@Inject(CatalogueService) private catalogue: CatalogueService) {}
  @Post('quote') quote(@Body() dto: QuoteCartDto) { return this.catalogue.quote(dto.items); }
}
@Controller('vendor/products')
@UseGuards(AuthGuard)
class VendorProductsController {
  constructor(@Inject(CatalogueService) private catalogue: CatalogueService) {}
  @Get() list(@Req() req: AuthenticatedRequest) { return this.catalogue.own(req.user); }
  @Post() create(@Req() req: AuthenticatedRequest, @Body() dto: CreateProductDto) { return this.catalogue.create(req.user, dto); }
  @Patch(':id') revise(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() dto: CreateProductDto) { return this.catalogue.revise(req.user, id, dto); }
}
@Controller('admin/products')
@UseGuards(AuthGuard, AdminGuard)
class AdminProductsController {
  constructor(@Inject(CatalogueService) private catalogue: CatalogueService) {}
  @Get() list() { return this.catalogue.reviewList(); }
  @Get('all') all() { return this.catalogue.adminList(); }
  @Patch(':id/media') setMedia(@Param('id') id: string, @Body() dto: ProductMediaDto) { return this.catalogue.setMedia(id, dto); }
  @Patch(':id/approve') approve(@Param('id') id: string, @Req() req: AuthenticatedRequest) { return this.catalogue.decide(id, true, req.user); }
  @Patch(':id/reject') reject(@Param('id') id: string, @Req() req: AuthenticatedRequest) { return this.catalogue.decide(id, false, req.user); }
}
@Module({ imports: [AuthModule, MongooseModule.forFeature([{ name: Product.name, schema: ProductSchema }, { name: VendorApplication.name, schema: VendorApplicationSchema }, { name: ProductReviewAudit.name, schema: ProductReviewAuditSchema }, { name: Category.name, schema: CategorySchema }, { name: Media.name, schema: MediaSchema }])], controllers: [CatalogueController, CartController, VendorProductsController, AdminProductsController], providers: [CatalogueService, AdminGuard] })
export class CatalogueModule {}
