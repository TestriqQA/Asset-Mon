import { IsEmail, IsString, MinLength, Matches, IsOptional } from 'class-validator';

export class SignupDto {
  @IsString() @MinLength(2) workspaceName: string;
  @IsString() @Matches(/^[a-z0-9-]{3,40}$/, { message: 'slug must be lowercase letters, numbers, dashes' })
  slug: string;
  @IsEmail() email: string;
  @IsString() @MinLength(8) password: string;
  @IsString() @MinLength(1) firstName: string;
  @IsString() @MinLength(1) lastName: string;
}

export class LoginDto {
  @IsEmail() email: string;
  @IsString() password: string;
  @IsOptional() @IsString() workspaceSlug?: string;
  @IsOptional() @IsString() totp?: string;
}

export class RefreshDto {
  @IsString() refreshToken: string;
}

export class LogoutDto {
  @IsOptional() @IsString() refreshToken?: string;
}

export class MfaStepDto {
  @IsString() ticket: string;
  @IsString() code: string;
}

/**
 * Spend a RESET_REQUIRED ticket. The real length / blocklist rules live in
 * assertPasswordPolicy (common/password.util) so the API has one answer to
 * "what counts as an acceptable password"; MinLength here is only a cheap
 * pre-filter that keeps obvious junk out of bcrypt.
 */
export class SetNewPasswordDto {
  @IsString() ticket: string;
  @IsString() @MinLength(10) newPassword: string;
  @IsString() confirmPassword: string;
}

export class ChangeOwnPasswordDto {
  @IsString() currentPassword: string;
  @IsString() @MinLength(10) newPassword: string;
}

export class AcceptInviteDto {
  @IsEmail() email: string;
  @IsString() @MinLength(8) password: string;
  @IsString() @MinLength(1) firstName: string;
  @IsString() @MinLength(1) lastName: string;
}
