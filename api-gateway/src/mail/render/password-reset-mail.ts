import { renderEmail, type RenderedEmail } from './email-layout';

export interface PasswordResetMail extends RenderedEmail {
  subject: string;
}

/**
 * Users have no stored language preference, so the reset mail is a compact
 * bilingual message (Vietnamese first) in the shared layout.  The address is
 * plain text in the model and escaped by the renderer.
 */
export function renderPasswordResetMail(input: {
  email: string;
  resetUrl: string;
}): PasswordResetMail {
  const subject =
    'Đặt lại mật khẩu TalentLens / Reset your TalentLens password';
  const rendered = renderEmail({
    lang: 'vi',
    title: subject,
    preheader:
      'Liên kết đặt lại mật khẩu có hiệu lực trong 1 giờ. / Your reset link is valid for one hour.',
    heading: 'Đặt lại mật khẩu / Reset your password',
    paragraphs: [
      `Bạn vừa yêu cầu đặt lại mật khẩu cho tài khoản TalentLens ${input.email}. Liên kết hết hạn sau 1 giờ.`,
      `You requested a password reset for the TalentLens account ${input.email}. The link expires in one hour.`,
    ],
    cta: {
      label: 'Đặt lại mật khẩu / Reset password',
      url: input.resetUrl,
      fallbackText:
        'Nếu nút không hoạt động, hãy dán liên kết này vào trình duyệt / If the button does not work, paste this link into your browser:',
    },
    footnote:
      'Nếu bạn không yêu cầu, hãy bỏ qua email này. / If you did not request this, you can ignore this email.',
    footer: 'TalentLens',
  });
  return { subject, ...rendered };
}
