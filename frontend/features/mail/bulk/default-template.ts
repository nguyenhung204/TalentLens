/** Built-in invitation used when HR picks no saved template. */
export function defaultBulkTemplate(language: 'vi' | 'en'): { subject: string; body: string } {
  if (language === 'vi') {
    return {
      subject: 'Thư mời phỏng vấn vị trí {{campaign_title}}',
      body:
        'Chào {{candidate_name}},\n\n' +
        '{{organization_name}} trân trọng mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\n' +
        'Nhấn vào nút bên dưới để bắt đầu phỏng vấn:\n{{interview_url}}\n\n' +
        'Trân trọng,\n{{recruiter_name}}',
    };
  }
  return {
    subject: 'Interview invitation for {{campaign_title}}',
    body:
      'Hello {{candidate_name}},\n\n' +
      '{{organization_name}} would like to invite you to interview for the {{campaign_title}} position.\n\n' +
      'Start your interview here:\n{{interview_url}}\n\n' +
      'Best regards,\n{{recruiter_name}}',
  };
}
