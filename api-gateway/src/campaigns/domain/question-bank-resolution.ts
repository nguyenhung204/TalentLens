import {
  answerForLanguage,
  isUsableExpectedAnswer,
} from '../expected-answer.util';

export type QuestionLanguage = 'en' | 'vi';

export interface BankQuestionTexts {
  question_text_en: string;
  question_text_vi: string | null;
  expected_answer_en: string | null;
  expected_answer_vi: string | null;
}

export interface ResolvedQuestion {
  questionText: string;
  expectedAnswer: string;
}

/** Anything other than 'vi' resolves to English (legacy behaviour). */
export function questionLanguage(
  language: string | undefined,
): QuestionLanguage {
  return language === 'vi' ? 'vi' : 'en';
}

/**
 * Bank-linked rows: question text always comes from the bank (not
 * client-editable); a usable HR-customized answer is preserved, otherwise the
 * bank sample answer for the language is copied.
 */
export function resolveBankQuestion(
  language: QuestionLanguage,
  bank: BankQuestionTexts,
  submittedAnswer: string,
): ResolvedQuestion {
  const questionText =
    language === 'vi'
      ? bank.question_text_vi || bank.question_text_en
      : bank.question_text_en;
  const expectedAnswer = isUsableExpectedAnswer(submittedAnswer)
    ? submittedAnswer
    : answerForLanguage(
        language,
        bank.expected_answer_en,
        bank.expected_answer_vi,
      );
  return { questionText, expectedAnswer };
}
