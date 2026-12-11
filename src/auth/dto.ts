import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
export class CredentialsDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(12) @MaxLength(72) password!: string;
}
export class TokenDto {
  @IsString() @MinLength(10) @MaxLength(256) refreshToken!: string;
}
