import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

export type UserRole = 'customer' | 'vendor' | 'admin';
@Schema({ timestamps: true })
export class User {
  @Prop({ lowercase: true, trim: true }) email?: string;
  @Prop({ default: false }) emailVerified!: boolean;
  @Prop() emailVerifiedAt?: Date;
  @Prop({ select: false }) passwordHash?: string;
  @Prop({ trim: true }) fullName?: string;
  @Prop() phone?: string;
  @Prop() countryCode?: string;
  @Prop({ default: false }) phoneVerified!: boolean;
  @Prop() phoneVerifiedAt?: Date;
  @Prop({ enum: ['en', 'hi'], default: 'en' }) preferredLanguage!: string;
  @Prop() termsAcceptedAt?: Date;
  @Prop({ default: false }) marketingConsent!: boolean;
  @Prop({ enum: ['password', 'phone'], default: 'password' }) authenticationMethod!: string;
  @Prop({ required: true, enum: ['customer', 'vendor', 'admin'], default: 'customer' }) role!: UserRole;
  @Prop({ default: false }) suspended!: boolean;
}
export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } }, name: 'email_unique_optional' });
UserSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: 'string' }, phoneVerified: true }, name: 'verified_phone_unique' });

@Schema({ timestamps: true })
export class OtpChallenge {
  @Prop({ required: true, unique: true }) phone!: string;
  @Prop({ required: true }) countryCode!: string;
  @Prop({ required: true, select: false }) codeHash!: string;
  @Prop({ required: true }) expiresAt!: Date;
  @Prop({ required: true }) sentAt!: Date;
  @Prop({ default: 0 }) attempts!: number;
  @Prop({ default: false }) used!: boolean;
  @Prop({ select: false }) profileHash?: string;
  @Prop() profileExpiresAt?: Date;
}
export const OtpChallengeSchema = SchemaFactory.createForClass(OtpChallenge);
@Schema({ timestamps: true })
export class Session {
  @Prop({ required: true, type: MongooseSchema.Types.ObjectId, ref: User.name, index: true }) userId!: Types.ObjectId;
  @Prop({ required: true, select: false }) refreshHash!: string;
  @Prop({ required: true, index: { expires: 0 } }) expiresAt!: Date;
  @Prop({ default: false }) revoked!: boolean;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: User.name }) impersonatedBy?: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Session' }) impersonatorSessionId?: Types.ObjectId;
  @Prop({ enum: ['customer', 'vendor'] }) impersonatedRole?: 'customer' | 'vendor';
}
export const SessionSchema = SchemaFactory.createForClass(Session);
