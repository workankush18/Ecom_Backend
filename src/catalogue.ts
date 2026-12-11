import { Controller, Get, Inject, Injectable, Module, NotFoundException, Param } from '@nestjs/common';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Model } from 'mongoose';

@Schema({ timestamps: true })
class Product {
  @Prop({ required: true, unique: true, index: true }) slug!: string;
  @Prop({ required: true }) name!: string;
  @Prop({ required: true }) description!: string;
  @Prop({ required: true, min: 0 }) pricePaise!: number;
  @Prop({ required: true }) vendorName!: string;
  @Prop() imageUrl?: string;
  @Prop({ default: false, index: true }) published!: boolean;
}
const ProductSchema = SchemaFactory.createForClass(Product);
@Injectable()
class CatalogueService {
  constructor(@InjectModel(Product.name) private readonly products: Model<Product>) {}
  async list() {
    const products = await this.products.find({ published: true }).sort({ createdAt: -1 }).limit(50).lean().exec();
    return products.map(({ slug, name, description, pricePaise, vendorName, imageUrl }) => ({ slug, name, description, pricePaise, vendorName, imageUrl }));
  }
  async find(slug: string) {
    const product = await this.products.findOne({ slug, published: true }).lean().exec();
    if (!product) return null;
    const { name, description, pricePaise, vendorName, imageUrl } = product;
    return { slug, name, description, pricePaise, vendorName, imageUrl };
  }
}
@Controller('products')
class CatalogueController {
  constructor(@Inject(CatalogueService) private readonly catalogue: CatalogueService) {}
  @Get() list() { return this.catalogue.list(); }
  @Get(':slug') async find(@Param('slug') slug: string) {
    const product = await this.catalogue.find(slug);
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }
}
@Module({ imports: [MongooseModule.forFeature([{ name: Product.name, schema: ProductSchema }])], controllers: [CatalogueController], providers: [CatalogueService] })
export class CatalogueModule {}
