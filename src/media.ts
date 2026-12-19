import { BadRequestException, Controller, ForbiddenException, Get, Inject, Injectable, Module, NotFoundException, Param, Post, Query, Req, Res, ServiceUnavailableException, StreamableFile, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { Model, Schema as MongoSchema, Types } from 'mongoose';
import { AuthGuard, AuthModule, Principal } from './auth/auth';
import { AdminGuard, VendorApplication, VendorApplicationSchema } from './vendors';
import { readConfig } from './config';

const folders = ['banners', 'products', 'categories', 'catalogues', 'pages', 'profiles', 'documents', 'videos'] as const;
type Folder = typeof folders[number];
type Upload = { buffer: Buffer; size: number; mimetype: string };
const maxSize = 25 * 1024 * 1024;
function fileType(file: Upload): { mime: string; extension: string } {
  const b = file.buffer;
  if (!b || !b.length || b.length > maxSize) throw new BadRequestException('File is empty or exceeds 25 MiB');
  const starts = (bytes: number[]) => b.subarray(0, bytes.length).equals(Buffer.from(bytes));
  if (file.mimetype === 'image/jpeg' && starts([0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', extension: 'jpg' };
  if (file.mimetype === 'image/png' && starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: 'image/png', extension: 'png' };
  if (file.mimetype === 'image/gif' && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('ascii'))) return { mime: 'image/gif', extension: 'gif' };
  if (file.mimetype === 'image/webp' && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', extension: 'webp' };
  if (file.mimetype === 'video/mp4' && b.subarray(4, 8).toString('ascii') === 'ftyp') return { mime: 'video/mp4', extension: 'mp4' };
  if (file.mimetype === 'application/pdf' && b.subarray(0, 5).toString('ascii') === '%PDF-') return { mime: 'application/pdf', extension: 'pdf' };
  throw new BadRequestException('Unsupported file type or invalid file contents');
}

@Schema({ timestamps: true })
export class Media {
  @Prop({ required: true, unique: true }) key!: string;
  @Prop({ required: true }) folder!: string;
  @Prop({ required: true }) mime!: string;
  @Prop({ required: true }) size!: number;
  @Prop({ required: true }) isPublic!: boolean;
  @Prop({ default: false }) isIllustration!: boolean;
  @Prop({ type: MongoSchema.Types.ObjectId, ref: 'User', index: true }) ownerId?: Types.ObjectId;
}
export const MediaSchema = SchemaFactory.createForClass(Media);
@Injectable()
class MediaService {
  private readonly config = readConfig();
  private readonly s3 = this.config.AWS_REGION && this.config.AWS_ACCESS_KEY_ID && this.config.AWS_SECRET_ACCESS_KEY ? new S3Client({ region: this.config.AWS_REGION, credentials: { accessKeyId: this.config.AWS_ACCESS_KEY_ID, secretAccessKey: this.config.AWS_SECRET_ACCESS_KEY } }) : undefined;
  constructor(@InjectModel(Media.name) private readonly media: Model<Media>, @InjectModel(VendorApplication.name) private readonly applications: Model<VendorApplication>) {}
  private storage() { if (!this.s3 || !this.config.AWS_S3_BUCKET) throw new ServiceUnavailableException('Media storage is not configured'); return { client: this.s3, bucket: this.config.AWS_S3_BUCKET }; }
  private describe(row: Media & { _id: Types.ObjectId }) { const id = row._id.toString(); return { id, key: row.key, folder: row.folder, mime: row.mime, size: row.size, isPublic: row.isPublic, isIllustration: row.isIllustration ?? false, url: row.isPublic ? `/api/v1/media/${id}` : `/api/v1/admin/media/${id}/download` }; }
  async upload(folder: string, files: Upload[], illustration?: string, ownerId?: string) {
    if (illustration !== undefined && illustration !== 'true' && illustration !== 'false') throw new BadRequestException('Invalid illustration flag');
    if (!folders.includes(folder as Folder)) throw new BadRequestException('Invalid media folder');
    if (!files?.length || files.length > 10) throw new BadRequestException('Choose between 1 and 10 files');
    const types = files.map(fileType);
    if (ownerId && (folder !== 'products' || types.some(type => !type.mime.startsWith('image/')))) throw new BadRequestException('Only product images may be uploaded');
    const { client, bucket } = this.storage();
    const results = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i], type = types[i];
      const key = `${folder}/${randomUUID()}.${type.extension}`;
      // Documents and profiles are always private. PDF files are never publicly served.
      const isPublic = !['profiles', 'documents'].includes(folder) && type.mime !== 'application/pdf';
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: file.buffer, ContentType: type.mime }));
      try { results.push(this.describe(await this.media.create({ key, folder, mime: type.mime, size: file.buffer.length, isPublic, isIllustration: illustration === 'true', ...(ownerId ? { ownerId } : {}) }))); }
      catch (error) { await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => undefined); throw error; }
    }
    return results;
  }
  async vendorUpload(user: Principal, files: Upload[], illustration?: string) {
    if (user.role !== 'vendor' || !await this.applications.exists({ userId: user.id, status: 'APPROVED' })) throw new ForbiddenException('An approved vendor application is required');
    return this.upload('products', files, illustration, user.id);
  }
  async list() { return (await this.media.find().sort({ _id: -1 }).limit(100).lean().exec()).map(row => this.describe(row)); }
  async productImages(before?: string) {
    if (before !== undefined && !/^[a-f\d]{24}$/i.test(before)) throw new BadRequestException('Invalid image cursor');
    const limit = 12;
    const rows = await this.media.find({ folder: 'products', isPublic: true, mime: { $in: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] }, ...(before ? { _id: { $lt: new Types.ObjectId(before) } } : {}) }).sort({ _id: -1 }).limit(limit + 1).lean().exec();
    const items = rows.slice(0, limit);
    return { items: items.map(row => this.describe(row)), nextCursor: rows.length > limit ? items[items.length - 1]._id.toString() : null };
  }
  async get(id: string, publicOnly: boolean) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException();
    const item = await this.media.findOne({ _id: id, ...(publicOnly ? { isPublic: true } : {}) }).lean().exec();
    if (!item) throw new NotFoundException();
    const { client, bucket } = this.storage();
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: item.key }));
    if (!(object.Body instanceof Readable)) throw new ServiceUnavailableException('Media is unavailable');
    return { item, body: object.Body };
  }
}
type ResponseHeaders = { setHeader(name: string, value: string): void };
@Controller('media')
class PublicMediaController {
  constructor(@Inject(MediaService) private media: MediaService) {}
  @Get(':id') async get(@Param('id') id: string, @Res({ passthrough: true }) response: ResponseHeaders) { const { item, body } = await this.media.get(id, true); response.setHeader('Content-Type', item.mime); response.setHeader('X-Content-Type-Options', 'nosniff'); response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); return new StreamableFile(body); }
}
@Controller('admin/media')
@UseGuards(AuthGuard, AdminGuard)
class AdminMediaController {
  constructor(@Inject(MediaService) private media: MediaService) {}
  @Get() list() { return this.media.list(); }
  @Get('product-images') productImages(@Query('before') before?: string) { return this.media.productImages(before); }
  @Post() @UseInterceptors(FilesInterceptor('files', 10, { limits: { fileSize: maxSize, files: 10 } })) upload(@Query('folder') folder: string, @Query('illustration') illustration: string | undefined, @UploadedFiles() files: Upload[]) { return this.media.upload(folder, files, illustration); }
  @Get(':id/download') async download(@Param('id') id: string, @Res({ passthrough: true }) response: ResponseHeaders) { const { item, body } = await this.media.get(id, false); response.setHeader('Content-Type', item.mime); response.setHeader('Content-Disposition', 'attachment'); response.setHeader('X-Content-Type-Options', 'nosniff'); return new StreamableFile(body); }
}
@Controller('vendor/media')
@UseGuards(AuthGuard)
class VendorMediaController {
  constructor(@Inject(MediaService) private media: MediaService) {}
  @Post() @UseInterceptors(FilesInterceptor('files', 10, { limits: { fileSize: maxSize, files: 10 } })) upload(@Req() req: { user: Principal }, @UploadedFiles() files: Upload[], @Query('illustration') illustration?: string) { return this.media.vendorUpload(req.user, files, illustration); }
}
@Module({ imports: [AuthModule, MongooseModule.forFeature([{ name: Media.name, schema: MediaSchema }, { name: VendorApplication.name, schema: VendorApplicationSchema }])], controllers: [PublicMediaController, AdminMediaController, VendorMediaController], providers: [MediaService, AdminGuard] })
export class MediaModule {}
