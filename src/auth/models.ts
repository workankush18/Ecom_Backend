import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

export type UserRole = 'customer' | 'vendor' | 'admin';
@Schema({ timestamps: true })
export class User {
  @Prop({ required: true, unique: true, index: true, lowercase: true, trim: true }) email!: string;
  @Prop({ required: true, select: false }) passwordHash!: string;
  @Prop({ required: true, enum: ['customer', 'vendor', 'admin'], default: 'customer' }) role!: UserRole;
  @Prop({ default: false }) suspended!: boolean;
}
export const UserSchema = SchemaFactory.createForClass(User);
@Schema({ timestamps: true })
export class Session {
  @Prop({ required: true, type: MongooseSchema.Types.ObjectId, ref: User.name, index: true }) userId!: Types.ObjectId;
  @Prop({ required: true, select: false }) refreshHash!: string;
  @Prop({ required: true, index: { expires: 0 } }) expiresAt!: Date;
  @Prop({ default: false }) revoked!: boolean;
}
export const SessionSchema = SchemaFactory.createForClass(Session);
