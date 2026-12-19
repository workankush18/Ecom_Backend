import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable, Module, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsMongoId, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { Model, Schema as MongoSchema, Types } from 'mongoose';
import { AuthGuard, AuthModule } from './auth/auth';
import { AdminGuard } from './vendors';

@Schema({ _id: false })
export class CategoryVariantOption {
  @Prop({ required: true, maxlength: 40 }) name!: string;
  @Prop({ type: [String], required: true }) values!: string[];
}
const CategoryVariantOptionSchema = SchemaFactory.createForClass(CategoryVariantOption);
@Schema({ timestamps: true })
export class Category {
  @Prop({ required: true, maxlength: 100 }) name!: string;
  @Prop({ required: true, maxlength: 100, unique: true, index: true }) normalizedName!: string;
  @Prop({ required: true, maxlength: 100, unique: true, index: true }) slug!: string;
  @Prop({ type: MongoSchema.Types.ObjectId, ref: Category.name, default: null, index: true }) parentId!: Types.ObjectId | null;
  @Prop({ type: [CategoryVariantOptionSchema], default: [] }) variantOptions!: CategoryVariantOption[];
}
export const CategorySchema = SchemaFactory.createForClass(Category);

class CreateCategoryDto {
  @IsString() @MinLength(2) @MaxLength(100) name!: string;
  @IsString() @MinLength(2) @MaxLength(100) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) slug!: string;
  @IsOptional() @IsMongoId() parentId?: string;
}
class CategoryVariantOptionDto {
  @IsString() @MinLength(1) @MaxLength(40) name!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @IsString({ each: true }) @MinLength(1, { each: true }) @MaxLength(80, { each: true }) values!: string[];
}
class CategoryOptionsDto { @IsArray() @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => CategoryVariantOptionDto) variantOptions!: CategoryVariantOptionDto[]; }

@Injectable()
class CategoryService {
  constructor(@InjectModel(Category.name) private categories: Model<Category>) {}

  async list() {
    const rows = await this.categories.find().sort({ name: 1, _id: 1 }).lean().exec();
    return rows.map(row => ({ id: row._id.toString(), name: row.name, slug: row.slug, parentId: row.parentId?.toString() ?? null, variantOptions: row.variantOptions ?? [] }));
  }
  async setOptions(id: string, dto: CategoryOptionsDto) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid category');
    const options = dto.variantOptions.map(option => ({ name: option.name.trim(), values: option.values.map(value => value.trim()) }));
    if (options.some(option => !option.name || option.values.some(value => !value) || new Set(option.values.map(value => value.toLowerCase())).size !== option.values.length) || new Set(options.map(option => option.name.toLowerCase())).size !== options.length) throw new BadRequestException('Option names and values must be unique and nonempty');
    const row = await this.categories.findByIdAndUpdate(id, { $set: { variantOptions: options } }, { new: true }).lean().exec();
    if (!row) throw new BadRequestException('Category not found');
    return { id: row._id.toString(), variantOptions: row.variantOptions };
  }

  async create(dto: CreateCategoryDto) {
    const name = dto.name.trim().replace(/\s+/g, ' ');
    if (name.length < 2) throw new BadRequestException('Category name must contain at least two characters');
    if (dto.parentId && !(await this.categories.exists({ _id: dto.parentId }))) throw new BadRequestException('Parent category not found');
    try {
      const category = await this.categories.create({ name, normalizedName: name.toLocaleLowerCase('en-US'), slug: dto.slug, parentId: dto.parentId ?? null });
      return { id: category._id.toString(), name: category.name, slug: category.slug, parentId: category.parentId?.toString() ?? null, variantOptions: category.variantOptions ?? [] };
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) throw new ConflictException('Category name or slug already exists');
      throw error;
    }
  }
}

@Controller('categories')
class PublicCategoriesController {
  constructor(@Inject(CategoryService) private categories: CategoryService) {}
  @Get() list() { return this.categories.list(); }
}

@Controller('admin/categories')
@UseGuards(AuthGuard, AdminGuard)
class AdminCategoriesController {
  constructor(@Inject(CategoryService) private categories: CategoryService) {}
  @Get() list() { return this.categories.list(); }
  @Post() create(@Body() dto: CreateCategoryDto) { return this.categories.create(dto); }
  @Patch(':id/variant-options') setOptions(@Param('id') id: string, @Body() dto: CategoryOptionsDto) { return this.categories.setOptions(id, dto); }
}

@Module({
  imports: [AuthModule, MongooseModule.forFeature([{ name: Category.name, schema: CategorySchema }])],
  controllers: [PublicCategoriesController, AdminCategoriesController],
  providers: [CategoryService, AdminGuard],
})
export class CategoriesModule {}
