import { Metadata } from '@grpc/grpc-js';
import type { GrpcClientService } from '../grpc-client';

/**
 * JD-tailored custom question proposals for a campaign: three questions from
 * the AI service when it answers in time, otherwise deterministic templates
 * built from the JD title and top competencies.
 */

export interface AiProposedQuestion {
  question_text: string;
  expected_answer: string;
  topic?: string;
  difficulty?: 'easy' | 'medium' | 'hard';
}

export interface ProposalContext {
  title: string;
  descriptionText: string;
  competencies: string[];
  language: 'en' | 'vi';
  campaignId: string;
}

export async function generateJdTailoredQuestions(
  grpcClient: GrpcClientService | undefined,
  params: ProposalContext,
): Promise<AiProposedQuestion[]> {
  const { title, descriptionText, competencies, language, campaignId } = params;
  const isVi = language === 'vi';

  const primarySkill =
    competencies[0] ||
    (isVi ? 'chuyên môn cốt lõi theo JD' : 'core technical requirement');
  const secondarySkill =
    competencies[1] ||
    (isVi ? 'xử lý sự cố và tối ưu' : 'system troubleshooting');
  const tertiarySkill =
    competencies[2] ||
    (isVi
      ? 'kiến trúc và quy chuẩn phát triển'
      : 'architecture & best practices');

  // Attempt AI Service gRPC call if available
  if (grpcClient) {
    try {
      const callOne = (idx: number, accepted: string[] = []) => {
        // The language travels as gRPC metadata (the request has no field for
        // it); without it the AI service falls back to English.
        const metadata = new Metadata();
        metadata.set('x-language-preference', language);
        if (accepted.length > 0) {
          // Questions already proposed, so the model does not repeat them.
          // gRPC metadata is ASCII-only: escape every non-ASCII character.
          const history = JSON.stringify(
            accepted.map((text) => ({ role: 'interviewer', text })),
          ).replace(
            /[\u0080-￿]/g,
            (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
          );
          metadata.set('x-conversation-history', history);
        }
        // Each call gets its own lead competency; otherwise independent calls
        // converge on the same question.
        const focus = competencies.slice(0, 5);
        const lead = focus.length > 0 ? idx % focus.length : 0;
        const rotated = [...focus.slice(lead), ...focus.slice(0, lead)];
        return grpcClient.callGenerateQuestion(
          {
            sessionId: `propose-${campaignId}-${Date.now()}-${idx}`,
            jobDescriptionText: descriptionText || title,
            competencies: rotated,
            questionIndex: idx,
            isGreeting: false,
            prescribedQuestionText: '',
            expectedAnswer: '',
            questionSource: 'custom_ai_proposal',
            // Only the greeting turn names the company and role.
            companyName: '',
            positionTitle: '',
          },
          { deadlineMs: 4000, metadata },
        );
      };
      const usable = (r: PromiseSettledResult<any>) =>
        r.status === 'fulfilled' && Boolean(r.value?.questionText?.trim());

      // Fast path: three independent calls in parallel.
      const settled = await Promise.allSettled(
        [0, 1, 2].map((i) => callOne(i)),
      );
      const valid = settled
        .filter((r): r is PromiseFulfilledResult<any> => usable(r))
        .map((r) => r.value);

      // Drop repeats (same question text) so the three options differ.
      const seen = new Set<string>();
      const distinct = valid.filter((r) => {
        const key = String(r.questionText).trim().toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      // Top up the missing slots one by one, telling the model what is taken.
      for (let attempt = 0; distinct.length < 3 && attempt < 3; attempt++) {
        const accepted = distinct.map((r) => String(r.questionText).trim());
        const [more] = await Promise.allSettled([
          callOne(distinct.length + attempt, accepted),
        ]);
        if (usable(more)) {
          const res = (more as PromiseFulfilledResult<any>).value;
          const key = String(res.questionText).trim().toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            distinct.push(res);
          }
        }
      }

      if (distinct.length >= 3) {
        return distinct.slice(0, 3).map((res, i) => {
          const concepts =
            Array.isArray(res.expectedConcepts) &&
            res.expectedConcepts.length > 0
              ? res.expectedConcepts.join('; ')
              : isVi
                ? 'Nêu rõ nguyên lý, giải thích các quyết định thiết kế và liên hệ kinh nghiệm dự án thực tế.'
                : 'Explain core principles, rationalize design choices, and reference practical project experience.';
          const expectedAnswer = isVi
            ? `Ứng viên cần giải thích rõ: ${concepts}`
            : `Candidate should clearly cover: ${concepts}`;
          return {
            question_text: res.questionText.trim(),
            expected_answer: expectedAnswer,
            topic:
              res.topic ||
              (i === 0
                ? isVi
                  ? 'Chuyên môn cốt lõi'
                  : 'Core Expertise'
                : i === 1
                  ? isVi
                    ? 'Xử lý tình huống'
                    : 'Scenario & Troubleshooting'
                  : isVi
                    ? 'Kiến trúc & Tối ưu'
                    : 'System & Best Practices'),
            difficulty: (res.difficultyLevel === 'hard' ||
            res.difficultyLevel === 'easy'
              ? res.difficultyLevel
              : 'medium') as 'easy' | 'medium' | 'hard',
          };
        });
      }
    } catch {
      // Fall back to synthesized questions
    }
  }

  // High quality domain-aligned options tailored to JD requirements
  if (isVi) {
    return [
      {
        question_text: `Với vị trí ${title}, bạn có thể chia sẻ một bài toán kỹ thuật phức tạp liên quan đến ${primarySkill} mà bạn từng trực tiếp thiết kế hoặc tối ưu? Bạn đã cân nhắc những phương án nào trước khi quyết định?`,
        expected_answer: `Ứng viên cần làm rõ: (1) Bối cảnh và khó khăn kỹ thuật với ${primarySkill}; (2) Phân tích ưu/nhược điểm các giải pháp kiến trúc; (3) Kết quả đo lường thực tế (tốc độ xử lý, độ trễ hoặc độ ổn định).`,
        topic: 'Chuyên môn kỹ thuật cốt lõi',
        difficulty: 'medium',
      },
      {
        question_text: `Trong một hệ thống đang vận hành, nếu xảy ra tình trạng nghẽn hiệu năng (bottleneck) hoặc lỗi xử lý liên quan đến ${secondarySkill}, quy trình bạn truy vết (debug) qua log, metrics và giải pháp khắc phục là gì?`,
        expected_answer: `Ứng viên cần thể hiện: (1) Phương pháp phân tích nguyên nhân gốc (Root Cause Analysis); (2) Các công cụ profiling / APM / logging sử dụng; (3) Biện pháp khắc phục ngắn hạn và giải pháp dài hạn để ngăn tái diễn.`,
        topic: 'Xử lý tình huống & Tối ưu thực tế',
        difficulty: 'hard',
      },
      {
        question_text: `Khi phát triển các module cho ${title}, bạn áp dụng các tiêu chuẩn và best practices nào về ${tertiarySkill}, bảo mật dữ liệu và kiểm thử tự động để đảm bảo hệ thống dễ bảo trì khi mở rộng quy mô?`,
        expected_answer: `Ứng viên cần nêu: (1) Quy chuẩn thiết kế mã nguồn và module; (2) Chiến lược kiểm thử tự động (Unit / Integration Test); (3) Cơ chế kiểm soát bảo mật, logging và tự động hóa triển khai.`,
        topic: 'Kiến trúc hệ thống & Best Practices',
        difficulty: 'medium',
      },
    ];
  } else {
    return [
      {
        question_text: `For this ${title} position, could you describe a complex engineering problem involving ${primarySkill} that you personally designed or optimized? What alternative solutions did you evaluate before deciding?`,
        expected_answer: `The candidate should articulate: (1) Specific context and technical challenge with ${primarySkill}; (2) Trade-off analysis among architectural alternatives; (3) Measurable outcome (latency, throughput, or reliability gains).`,
        topic: 'Core Technical Competency',
        difficulty: 'medium',
      },
      {
        question_text: `In a production environment, if a major performance bottleneck or processing issue occurs around ${secondarySkill}, what is your end-to-end diagnostic and troubleshooting workflow?`,
        expected_answer: `The candidate should demonstrate: (1) Root Cause Analysis methodology; (2) Profiling, APM, and distributed logging tools utilized; (3) Immediate mitigation strategy and long-term preventive measures.`,
        topic: 'Troubleshooting & Incident Response',
        difficulty: 'hard',
      },
      {
        question_text: `When building services for ${title}, what engineering standards and patterns do you follow regarding ${tertiarySkill}, data security, and automated testing to ensure long-term maintainability?`,
        expected_answer: `The candidate should cover: (1) Modular architecture and clean code practices; (2) Automated testing strategy (Unit / Integration); (3) Security hardening, observability, and CI/CD automation.`,
        topic: 'System Design & Best Practices',
        difficulty: 'medium',
      },
    ];
  }
}
