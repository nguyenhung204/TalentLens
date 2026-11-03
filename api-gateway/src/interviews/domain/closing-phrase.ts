/**
 * Goodbye spoken when the candidate ends the session from the room.
 *
 * Identical to workflow-service `closingSpoken` (route_policy.go): thank the
 * candidate and state the next step without promising a timeline. Also listed
 * in ai-service `GATEWAY_CLOSING_PHRASES` (audio/synthesis/capacity.py) so the
 * fixed-phrase TTS cache can serve it; keep all three in sync.
 */
export const SESSION_CLOSING_TEXT = {
  vi: 'Buổi phỏng vấn của chúng ta đến đây là kết thúc. Cảm ơn bạn rất nhiều vì đã dành thời gian và chia sẻ cởi mở hôm nay. Đội ngũ tuyển dụng sẽ xem xét các câu trả lời của bạn và liên hệ với bạn về bước tiếp theo. Chúc bạn một ngày tốt lành!',
  en: 'That brings our interview to a close. Thank you sincerely for your time and for sharing so openly today. The hiring team will review your answers and contact you about the next step. Have a great day!',
} as const;
