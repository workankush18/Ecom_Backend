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
class VariantOption {
  @Prop({ required: true, maxlength: 40 }) name!: string;
  @Prop({ required: true, maxlength: 80 }) value!: string;
}
const VariantOptionSchema = SchemaFactory.createForClass(VariantOption);
@Schema({ _id: false })
class ProductVariant {
  @Prop({ required: true }) id!: string;
  @Prop({ type: [VariantOptionSchema], required: true }) options!: VariantOption[];
  @Prop({ required: true, min: 0 }) pricePaise!: number;
  @Prop({ required: true, min: 0 }) stock!: number;
  @Prop({ type: [String], default: undefined }) imageIds?: string[];
}
const ProductVariantSchema = SchemaFactory.createForClass(ProductVariant);
@Schema({ _id: false })
class ProductImage {
  @Prop({ required: true }) id!: string;
  @Prop({ default: false }) isIllustration!: boolean;
}
const ProductImageSchema = SchemaFactory.createForClass(ProductImage);
@Schema({ _id: false })
class ProductRevision {
  @Prop({ required: true }) id!: string;
  @Prop({ required: true, maxlength: 120 }) name!: string;
  @Prop({ required: true, maxlength: 2000 }) description!: string;
  @Prop({ required: true, min: 0 }) pricePaise!: number;
  @Prop({ type: MongoSchema.Types.ObjectId, ref: 'Category' }) categoryId?: Types.ObjectId;
  @Prop({ type: [ProductVariantSchema], default: undefined }) variants?: ProductVariant[];
  @Prop({ type: [ProductImageSchema], default: undefined }) images?: ProductImage[];
  @Prop({ min: 0 }) stock?: number;
  @Prop({ min: 0, default: 0 }) inventoryVersion?: number;
}
const ProductRevisionSchema = SchemaFactory.createForClass(ProductRevision);
@Schema({ timestamps: true })
export class Product {
  @Prop({ required: true, unique: true, index: true }) slug!: string;
  @Prop({ required: true, maxlength: 120 }) name!: string;
  @Prop({ required: true, maxlength: 2000 }) description!: string;
  @Prop({ required: true, min: 0 }) pricePaise!: number;
  @Prop({ required: true }) vendorName!: string;
  @Prop({ type: MongoSchema.Types.ObjectId, ref: 'User', index: true }) vendorId?: Types.ObjectId;
  @Prop({ min: 0, default: 0 }) stock!: number;
  @Prop({ min: 0, default: 0 }) checkoutReservations!: number;
  @Prop({ min: 0, default: 0 }) inventoryVersion!: number;
  @Prop({ enum: ['DRAFT', 'PENDING_APPROVAL', 'PUBLISHED', 'REJECTED'], index: true }) status?: string;
  @Prop() imageUrl?: string;
  @Prop({ type: [ProductImageSchema], default: undefined }) images?: ProductImage[];
  @Prop({ type: [ProductVariantSchema], default: undefined }) variants?: ProductVariant[];
  @Prop({ default: false }) imageIsIllustration?: boolean;
  @Prop() demoReference?: string;
  @Prop({ type: MongoSchema.Types.ObjectId, ref: 'Category', index: true }) categoryId?: Types.ObjectId;
  @Prop({ default: false, index: true }) published!: boolean;
  @Prop({ type: ProductRevisionSchema }) pendingRevision?: ProductRevision;
}
export const ProductSchema = SchemaFactory.createForClass(Product);
@Schema({ timestamps: true })
class ProductReviewAudit {
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, index: true }) productId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) actorId!: Types.ObjectId;
  @Prop({ required: true, enum: ['PUBLISHED', 'REJECTED', 'REVISION_PUBLISHED', 'REVISION_REJECTED', 'ADMIN_OPTIONS_UPDATED'] }) decision!: string;
}
const ProductReviewAuditSchema = SchemaFactory.createForClass(ProductReviewAudit);
class VariantOptionDto {
  @IsString() @MinLength(1) @MaxLength(40) name!: string;
  @IsString() @MinLength(1) @MaxLength(80) value!: string;
}
class ProductVariantDto {
  @IsOptional() @IsString() @Matches(/^[a-f0-9]{24}$/) id?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => VariantOptionDto) options!: VariantOptionDto[];
  @IsInt() @Min(0) @Max(100000000) pricePaise!: number;
  @IsInt() @Min(0) @Max(1000000) stock!: number;
  @ValidateIf((_object, value) => value !== undefined) @IsArray() @ArrayMaxSize(10) @IsMongoId({ each: true }) imageIds?: string[];
  // Public responses include resolved images; accept and ignore them when clients
  // round-trip a variant, since only validated gallery IDs control associations.
  @ValidateIf((_object, value) => value !== undefined) @IsArray() @ArrayMaxSize(10) images?: unknown[];
}
class CreateProductDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsString() @MinLength(2) @MaxLength(2000) description!: string;
  @IsInt() @Min(0) @Max(100000000) pricePaise!: number;
  @IsInt() @Min(0) @Max(1000000) stock!: number;
  @IsOptional() @IsMongoId() categoryId?: string;
  @IsOptional() @IsString() @MaxLength(160) @Matches(/^\/images\/demo\/[a-z0-9-]+\.png$/) imageUrl?: string;
  @IsOptional() @IsBoolean() saveAsDraft?: boolean;
  @ValidateIf((_object, value) => value !== undefined) @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ProductVariantDto) variants?: ProductVariantDto[];
  @ValidateIf((_object, value) => value !== undefined) @IsArray() @ArrayMaxSize(10) @IsMongoId({ each: true }) imageIds?: string[];
}
class ProductMediaDto {
  @ValidateIf((_object, value) => value !== null) @IsMongoId() mediaId!: string | null;
}
class AdminProductOptionsDto {
  @IsOptional() @IsMongoId() categoryId?: string;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ProductVariantDto) variants!: ProductVariantDto[];
  @IsInt() @Min(0) @Max(100000000) pricePaise!: number;
  @IsInt() @Min(0) @Max(1000000) stock!: number;
  @ValidateIf((_object, value) => value !== undefined) @IsArray() @ArrayMaxSize(10) @IsMongoId({ each: true }) imageIds?: string[];
}
class CartItemDto {
  @IsString() @MaxLength(100) @Matches(/^[a-z0-9-]+$/) slug!: string;
  @IsInt() @Min(1) @Max(1000) quantity!: number;
  @ValidateIf((_object, value) => value !== undefined) @IsString() @Matches(/^[a-f0-9]{24}$/) variantId?: string;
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
    const { slug, name, description, pricePaise, vendorName, imageUrl, imageIsIllustration, stock, categoryId, variants } = product;
    const images = product.images?.length ? product.images.map(image => ({ url: `/api/v1/media/${image.id}`, isIllustration: image.isIllustration })) : imageUrl ? [{ url: imageUrl, isIllustration: imageIsIllustration ?? false }] : [];
    const gallery = new Map((product.images ?? []).map(image => [image.id, { url: `/api/v1/media/${image.id}`, isIllustration: image.isIllustration }]));
    const legacyImageId = imageUrl?.match(/^\/api\/v1\/media\/([a-f0-9]{24})$/)?.[1];
    if (legacyImageId && !gallery.has(legacyImageId)) gallery.set(legacyImageId, { url: imageUrl!, isIllustration: imageIsIllustration ?? false });
    const publicVariants = (variants ?? []).map(variant => ({ ...variant, imageIds: variant.imageIds ?? [], images: (variant.imageIds ?? []).flatMap(id => gallery.has(id) ? [gallery.get(id)!] : []) }));
    return { slug, name, description: displayDescription(description), pricePaise, vendorName, imageUrl, imageIsIllustration: imageIsIllustration ?? false, images, variants: publicVariants, categoryId: categoryId?.toString(), stock: stock ?? 0 };
  }
  private async details(user: Principal, dto: CreateProductDto, existing?: Product) {
    const categoryId = dto.categoryId ?? existing?.categoryId?.toString();
    const category = categoryId ? await this.categories.findById(categoryId).lean().exec() : null;
    if (categoryId && !category) throw new BadRequestException('Category not found');
    const existingVariants = new Map((existing?.variants ?? []).map(v => [v.id, v]));
    const optionKey = (options: { name: string; value: string }[]) => JSON.stringify(options.map(o => [o.name.trim().toLowerCase(), o.value.trim().toLowerCase()]).sort((a, b) => a[0].localeCompare(b[0])));
    const variants = dto.variants?.map(v => ({ id: v.id && optionKey(existingVariants.get(v.id)?.options ?? []) === optionKey(v.options) ? v.id : randomBytes(12).toString('hex'), options: v.options.map(o => ({ name: o.name.trim(), value: o.value.trim() })), pricePaise: v.pricePaise, stock: v.stock, imageIds: v.imageIds }));
    if (dto.variants) {
      if (dto.variants.some(v => v.id && !existingVariants.has(v.id))) throw new BadRequestException('Invalid variant');
      const submittedIds = dto.variants.map(v => v.id).filter(Boolean);
      if (new Set(submittedIds).size !== submittedIds.length) throw new BadRequestException('Duplicate variant ID');
      const configured = category?.variantOptions ?? [];
      const expected = JSON.stringify(configured.map(option => option.name.toLowerCase()).sort());
      const seen = new Set<string>(); let shape: string | undefined;
      for (const variant of variants!) {
        if (variant.options.some(option => !option.name || !option.value)) throw new BadRequestException('Variant options cannot be empty');
        const names = variant.options.map(o => o.name.toLowerCase());
        if (new Set(names).size !== names.length) throw new BadRequestException('Duplicate option name');
        const current = JSON.stringify([...names].sort());
        const previous = existingVariants.get(variant.id);
        const unchanged = !!previous && categoryId === existing?.categoryId?.toString() && optionKey(previous.options) === optionKey(variant.options);
        if ((configured.length && !unchanged && current !== expected) || (shape && current !== shape)) throw new BadRequestException('Each variant must use the category options');
        if (configured.length && !unchanged && variant.options.some(option => !configured.find(item => item.name.toLowerCase() === option.name.toLowerCase())?.values.some(value => value.toLowerCase() === option.value.toLowerCase()))) throw new BadRequestException('Choose values configured for this category');
        shape = current;
        const key = optionKey(variant.options);
        if (seen.has(key)) throw new BadRequestException('Duplicate variant combination');
        seen.add(key);
      }
      if (variants!.length) {
        const order = variants![0].options.map(option => option.name.toLowerCase());
        for (const variant of variants!) variant.options.sort((a, b) => order.indexOf(a.name.toLowerCase()) - order.indexOf(b.name.toLowerCase()));
      }
    }
    let images: ProductImage[] | undefined;
    if (dto.imageIds !== undefined) {
      if (new Set(dto.imageIds).size !== dto.imageIds.length) throw new BadRequestException('Duplicate image');
      const old = new Set((existing?.images ?? []).map(image => image.id));
      const oldMain = existing?.imageUrl?.match(/^\/api\/v1\/media\/([a-f0-9]{24})$/)?.[1];
      if (oldMain) old.add(oldMain);
      const rows = await this.media.find({ _id: { $in: dto.imageIds }, folder: 'products', isPublic: true, mime: { $in: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] } }).lean().exec();
      const map = new Map(rows.map(row => [row._id.toString(), row]));
      images = dto.imageIds.map(id => {
        const row = map.get(id);
        if (!row || (user.role !== 'admin' && !old.has(id) && row.ownerId?.toString() !== user.id)) throw new BadRequestException('Image unavailable');
        return { id, isIllustration: row.isIllustration ?? false };
      });
    }
    const galleryIds = new Set((images ?? existing?.images ?? []).map(image => image.id));
    const oldMain = existing?.imageUrl?.match(/^\/api\/v1\/media\/([a-f0-9]{24})$/)?.[1];
    if (images === undefined && oldMain) galleryIds.add(oldMain);
    for (const variant of variants ?? []) {
      if (variant.imageIds !== undefined) {
        if (new Set(variant.imageIds).size !== variant.imageIds.length) throw new BadRequestException('Duplicate variant image');
        if (variant.imageIds.some(id => !galleryIds.has(id))) throw new BadRequestException('Variant images must be in the product gallery');
      } else {
        variant.imageIds = (existingVariants.get(variant.id)?.imageIds ?? []).filter(id => galleryIds.has(id));
      }
    }
    return { categoryId, variants, images };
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
    if (new Set(items.map(item => `${item.slug}:${item.variantId ?? ''}`)).size !== items.length) throw new BadRequestException('Duplicate cart items');
    const products = await this.products.find({ slug: { $in: slugs }, published: true }).lean().exec();
    const bySlug = new Map(products.map(product => [product.slug, product]));
    const lines = items.map(item => {
      const product = bySlug.get(item.slug);
      const variant = product?.variants?.find(v => v.id === item.variantId);
      if (!product || (product.variants?.length ? !variant : !!item.variantId)) return { ...item, status: 'UNAVAILABLE' as const, product: null };
      const pricePaise = variant?.pricePaise ?? product.pricePaise, stock = variant?.stock ?? product.stock;
      if (!Number.isSafeInteger(pricePaise) || pricePaise < 0 || !Number.isSafeInteger(stock) || stock < 0) return { ...item, status: 'UNAVAILABLE' as const, product: null };
      const publicProduct = this.publicProduct(product);
      const selectedImages = publicProduct.variants.find(v => v.id === variant?.id)?.images ?? [];
      return { ...item, status: item.quantity <= stock ? 'AVAILABLE' as const : 'INSUFFICIENT_STOCK' as const, product: { ...publicProduct, ...(selectedImages.length ? { images: selectedImages, imageUrl: selectedImages[0].url, imageIsIllustration: selectedImages[0].isIllustration } : {}), pricePaise, stock, selectedOptions: variant?.options ?? [] } };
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
    const { categoryId, variants, images } = await this.details(user, dto);
    const pricePaise = variants?.length ? Math.min(...variants.map(v => v.pricePaise)) : dto.pricePaise;
    const stock = variants?.length ? variants.reduce((sum, v) => sum + v.stock, 0) : dto.stock;
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'product';
    const product = await this.products.create({ name, description, demoReference: extractDemoReference(description), pricePaise, stock, imageUrl: images?.[0] ? `/api/v1/media/${images[0].id}` : dto.imageUrl, imageIsIllustration: images?.[0]?.isIllustration ?? false, images, variants, categoryId, slug: `${base}-${randomBytes(6).toString('hex')}`, vendorName: application.businessName, vendorId: user.id, status: dto.saveAsDraft ? 'DRAFT' : 'PENDING_APPROVAL', published: false });
    return { id: product.id, slug: product.slug, name: product.name, status: product.status };
  }
  async own(user: Principal) {
    if (user.role !== 'vendor') throw new ForbiddenException('Vendor access required');
    const products = await this.products.find({ vendorId: user.id }).sort({ createdAt: -1 }).limit(100).lean().exec();
    return products.map(p => ({ id: p._id.toString(), slug: p.slug, name: p.name, description: displayDescription(p.description), demoReference: p.demoReference ?? extractDemoReference(p.description), pricePaise: p.pricePaise, stock: p.stock, status: p.status, imageUrl: p.imageUrl, images: p.images ?? (p.imageUrl?.match(/^\/api\/v1\/media\/([a-f0-9]{24})$/) ? [{ id: p.imageUrl.split('/').pop()!, isIllustration: p.imageIsIllustration ?? false }] : []), variants: p.variants ?? [], categoryId: p.categoryId?.toString(), revisionPending: Boolean(p.pendingRevision) }));
  }
  async revise(user: Principal, id: string, dto: CreateProductDto) {
    if (user.role !== 'vendor') throw new ForbiddenException('Vendor access required');
    if (dto.imageUrl !== undefined) throw new BadRequestException('Changing image URL during revision is not supported');
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Product not found');
    const application = await this.applications.findOne({ userId: user.id, status: 'APPROVED' }).lean().exec();
    if (!application) throw new ForbiddenException('An approved vendor application is required');
    const name = dto.name.trim();
    const description = dto.description.trim();
    if (name.length < 2 || description.length < 2) throw new ConflictException('Name and description are required');
    const existing = await this.products.findOne({ _id: id, vendorId: user.id }).lean().exec();
    if (!existing) throw new NotFoundException('Product not found or not available for revision');
    if (existing.variants?.length && dto.variants === undefined) throw new BadRequestException('Include the product variants when editing');
    const { categoryId, variants, images } = await this.details(user, dto, existing);
    const pricePaise = variants?.length ? Math.min(...variants.map(v => v.pricePaise)) : dto.pricePaise;
    const stock = variants?.length ? variants.reduce((sum, v) => sum + v.stock, 0) : dto.stock;
    const revisionDetails = { ...(dto.categoryId !== undefined ? { categoryId } : {}), ...(variants !== undefined ? { variants, stock } : {}), ...(images !== undefined ? { images } : {}) };
    const reference = existing.demoReference ?? extractDemoReference(existing.description);
    // Published content remains live while a draft revision is reviewed. Stock is operational
    // data and updates immediately; approval never overwrites subsequent stock changes.
    const live = dto.saveAsDraft ? null : await this.products.findOneAndUpdate(
      { _id: id, vendorId: user.id, status: 'PUBLISHED', pendingRevision: null, ...(variants === undefined && !existing.variants?.length ? { checkoutReservations: { $in: [0, null] }, stock: existing.stock } : {}) },
      { $set: { pendingRevision: { id: randomBytes(12).toString('hex'), name, description, pricePaise, inventoryVersion: existing.inventoryVersion ?? 0, ...revisionDetails }, ...(variants === undefined && !existing.variants?.length ? { stock: dto.stock } : {}) } },
      { new: true },
    ).lean().exec();
    if (live) return { id: live._id.toString(), slug: live.slug, name, status: 'PENDING_APPROVAL', revisionPending: true };
    if (existing.status === 'PUBLISHED' && variants === undefined && !existing.variants?.length && !dto.saveAsDraft) throw new ConflictException('Stock changed or checkout is in progress. Please retry later.');
    const product = await this.products.findOneAndUpdate(
      { _id: id, vendorId: user.id, status: { $in: ['REJECTED', 'DRAFT'] } },
      { $set: { name, description, ...(reference ? { demoReference: reference } : {}), pricePaise, stock, ...(categoryId ? { categoryId } : {}), ...(variants !== undefined ? { variants } : {}), ...(images !== undefined ? { images, ...(images[0] ? { imageUrl: `/api/v1/media/${images[0].id}`, imageIsIllustration: images[0].isIllustration } : {}) } : {}), status: dto.saveAsDraft ? 'DRAFT' : 'PENDING_APPROVAL', published: false }, ...(images?.length === 0 ? { $unset: { imageUrl: 1, imageIsIllustration: 1 } } : {}) },
      { new: true },
    ).lean().exec();
    if (!product) throw new NotFoundException('Product not found or not available for revision');
    return { id: product._id.toString(), slug: product.slug, name: product.name, status: product.status };
  }
  async reviewList() {
    const products = await this.products.find({ $or: [{ status: 'PENDING_APPROVAL' }, { status: 'PUBLISHED', pendingRevision: { $ne: null } }] }).sort({ updatedAt: 1 }).limit(100).lean().exec();
    return products.map(p => ({ id: p._id.toString(), slug: p.slug, name: p.pendingRevision?.name ?? p.name, description: displayDescription(p.pendingRevision?.description ?? p.description), pricePaise: p.pendingRevision?.pricePaise ?? p.pricePaise, stock: p.pendingRevision?.stock ?? p.stock, variants: p.pendingRevision?.variants ?? p.variants ?? [], images: p.pendingRevision?.images ?? p.images ?? (p.imageUrl?.match(/^\/api\/v1\/media\/([a-f0-9]{24})$/) ? [{ id: p.imageUrl.split('/').pop()!, isIllustration: p.imageIsIllustration ?? false }] : []), vendorName: p.vendorName, isRevision: Boolean(p.pendingRevision) }));
  }
  async adminList(before?: string) {
    if (before !== undefined && !/^[a-f0-9]{24}$/.test(before)) throw new BadRequestException('Invalid product cursor');
    const limit = 100;
    const products = await this.products.find(before ? { _id: { $lt: new Types.ObjectId(before) } } : {}).sort({ _id: -1 }).limit(limit + 1).lean().exec();
    return {
      items: products.slice(0, limit).map(p => ({ id: p._id.toString(), slug: p.slug, name: p.name, description: displayDescription(p.description), pricePaise: p.pricePaise, stock: p.stock, status: p.status ?? null, published: p.published, imageUrl: p.imageUrl, images: p.images ?? (p.imageUrl?.match(/^\/api\/v1\/media\/([a-f0-9]{24})$/) ? [{ id: p.imageUrl.split('/').pop()!, isIllustration: p.imageIsIllustration ?? false }] : []), variants: p.variants ?? [], categoryId: p.categoryId?.toString(), vendorName: p.vendorName, revisionPending: Boolean(p.pendingRevision) })),
      limit,
      truncated: products.length > limit,
      nextCursor: products.length > limit ? products[limit - 1]._id.toString() : null,
    };
  }
  async adminSetOptions(id: string, dto: AdminProductOptionsDto, user: Principal) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Product not found');
    const session = await this.connection.startSession();
    try {
      return await session.withTransaction(async () => {
        const current = await this.products.findById(id).session(session).lean().exec();
        if (!current) throw new NotFoundException('Product not found');
        if (current.pendingRevision) throw new ConflictException('Review the pending revision before editing options');
        if (current.checkoutReservations > 0) throw new ConflictException('Options cannot be changed while a checkout is in progress');
        const { categoryId, variants, images } = await this.details(user, { ...dto, name: current.name, description: current.description }, current);
        const pricePaise = variants?.length ? Math.min(...variants.map(v => v.pricePaise)) : dto.pricePaise;
        const stock = variants?.length ? variants.reduce((sum, v) => sum + v.stock, 0) : dto.stock;
        const set = { pricePaise, stock, variants, ...(categoryId ? { categoryId } : {}), ...(images !== undefined ? { images, ...(images[0] ? { imageUrl: `/api/v1/media/${images[0].id}`, imageIsIllustration: images[0].isIllustration } : {}) } : {}) };
        await this.products.updateOne({ _id: id }, { $set: set, ...(images?.length === 0 ? { $unset: { imageUrl: 1, imageIsIllustration: 1 } } : {}) }, { session });
        await this.reviews.create([{ productId: current._id, actorId: user.id, decision: 'ADMIN_OPTIONS_UPDATED' }], { session });
        return { id, updated: true };
      });
    } finally { await session.endSession(); }
  }
  async setMedia(id: string, dto: ProductMediaDto) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Product not found');
    const current = await this.products.findById(id).lean().exec();
    if (!current) throw new NotFoundException('Product not found');
    if (current.pendingRevision?.images !== undefined || current.pendingRevision?.variants !== undefined) throw new ConflictException('Review the pending image changes before changing the main image');
    let imageIsIllustration = false;
    if (dto.mediaId) {
      const item = await this.media.findOne({ _id: dto.mediaId, folder: 'products', isPublic: true, mime: { $in: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] } }).lean().exec();
      if (!item) throw new BadRequestException('Select an uploaded product image');
      imageIsIllustration = item.isIllustration ?? false;
    }
    const previous = current.imageUrl?.match(/^\/api\/v1\/media\/([a-f0-9]{24})$/)?.[1];
    const gallery = current.images?.length ? current.images : previous ? [{ id: previous, isIllustration: current.imageIsIllustration ?? false }] : [];
    const remaining = gallery.filter(image => image.id !== dto.mediaId && (!!dto.mediaId || image.id !== previous));
    const images = dto.mediaId ? [{ id: dto.mediaId, isIllustration: imageIsIllustration }, ...remaining] : remaining;
    if (images.length > 10) throw new BadRequestException('A product may have at most 10 images');
    const nextUrl = images[0] ? `/api/v1/media/${images[0].id}` : undefined;
    // Remove only the image association; do not overwrite variant stock or other
    // fields that may have changed since the product was read.
    const pull = !dto.mediaId && previous && current.variants?.length ? { $pull: { 'variants.$[].imageIds': previous } } : {};
    const update = nextUrl ? { $set: { imageUrl: nextUrl, imageIsIllustration: images[0].isIllustration, images }, ...pull } : { $set: { images }, $unset: { imageUrl: 1, imageIsIllustration: 1 }, ...pull };
    const product = await this.products.findOneAndUpdate({ _id: id, imageUrl: current.imageUrl ?? { $exists: false } }, update, { new: true }).lean().exec();
    if (!product) throw new ConflictException('Product image changed. Please refresh and try again');
    return { id: product._id.toString(), imageUrl: product.imageUrl ?? null };
  }
  async decide(id: string, approve: boolean, actor: Principal) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Product not found');
    const session = await this.connection.startSession();
    try {
      return await session.withTransaction(async () => {
        const candidate = await this.products.findById(id).session(session).lean().exec();
        const revision = candidate?.status === 'PUBLISHED' ? candidate.pendingRevision : undefined;
        if (approve && revision && (candidate?.checkoutReservations ?? 0) > 0) throw new ConflictException('Review cannot be completed while checkout is in progress');
        if (approve && revision?.variants !== undefined && (revision.inventoryVersion ?? 0) !== (candidate?.inventoryVersion ?? 0)) throw new ConflictException('Stock changed since this revision was submitted. Reject it and submit an updated revision.');
        const status = approve ? 'PUBLISHED' : 'REJECTED';
        const reference = candidate?.demoReference ?? (candidate ? extractDemoReference(candidate.description) : undefined);
        const revisionSet = revision ? { name: revision.name, description: revision.description, pricePaise: revision.pricePaise, ...(revision.categoryId ? { categoryId: revision.categoryId } : {}), ...(revision.variants !== undefined ? { variants: revision.variants, stock: revision.stock } : {}), ...(revision.images !== undefined ? { images: revision.images, ...(revision.images[0] ? { imageUrl: `/api/v1/media/${revision.images[0].id}`, imageIsIllustration: revision.images[0].isIllustration } : {}) } : {}), ...(reference ? { demoReference: reference } : {}) } : {};
        const product = revision
          ? await this.products.findOneAndUpdate({ _id: id, status: 'PUBLISHED', 'pendingRevision.id': revision.id }, { ...(approve ? { $set: revisionSet } : {}), $unset: { pendingRevision: 1, ...(approve && revision.images?.length === 0 ? { imageUrl: 1, imageIsIllustration: 1 } : {}) } }, { new: true, session }).lean().exec()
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
  @Get('all') all(@Query('before') before?: string) { return this.catalogue.adminList(before); }
  @Patch(':id/media') setMedia(@Param('id') id: string, @Body() dto: ProductMediaDto) { return this.catalogue.setMedia(id, dto); }
  @Patch(':id/options') setOptions(@Param('id') id: string, @Body() dto: AdminProductOptionsDto, @Req() req: AuthenticatedRequest) { return this.catalogue.adminSetOptions(id, dto, req.user); }
  @Patch(':id/approve') approve(@Param('id') id: string, @Req() req: AuthenticatedRequest) { return this.catalogue.decide(id, true, req.user); }
  @Patch(':id/reject') reject(@Param('id') id: string, @Req() req: AuthenticatedRequest) { return this.catalogue.decide(id, false, req.user); }
}
@Module({ imports: [AuthModule, MongooseModule.forFeature([{ name: Product.name, schema: ProductSchema }, { name: VendorApplication.name, schema: VendorApplicationSchema }, { name: ProductReviewAudit.name, schema: ProductReviewAuditSchema }, { name: Category.name, schema: CategorySchema }, { name: Media.name, schema: MediaSchema }])], controllers: [CatalogueController, CartController, VendorProductsController, AdminProductsController], providers: [CatalogueService, AdminGuard] })
export class CatalogueModule {}
