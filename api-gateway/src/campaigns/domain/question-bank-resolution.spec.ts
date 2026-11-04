import {
  questionLanguage,
  resolveBankQuestion,
} from './question-bank-resolution';

const bank = {
  question_text_en: 'EN text',
  question_text_vi: 'VI text',
  expected_answer_en: 'EN answer',
  expected_answer_vi: 'VI answer',
};

describe('question-bank-resolution', () => {
  it('questionLanguage maps anything but vi to en', () => {
    expect(questionLanguage('vi')).toBe('vi');
    expect(questionLanguage('en')).toBe('en');
    expect(questionLanguage(undefined)).toBe('en');
    expect(questionLanguage('fr')).toBe('en');
  });

  it('keeps a usable submitted answer and takes the bank text for the language', () => {
    expect(resolveBankQuestion('en', bank, 'HR rubric')).toEqual({
      questionText: 'EN text',
      expectedAnswer: 'HR rubric',
    });
    expect(resolveBankQuestion('vi', bank, 'HR rubric')).toEqual({
      questionText: 'VI text',
      expectedAnswer: 'HR rubric',
    });
  });

  it('copies the bank sample answer when the submitted answer is empty/junk', () => {
    expect(resolveBankQuestion('en', bank, '').expectedAnswer).toBe(
      'EN answer',
    );
    expect(resolveBankQuestion('vi', bank, '$7a').expectedAnswer).toBe(
      'VI answer',
    );
  });

  it('falls back to EN text/answer when the VI variant is missing', () => {
    const enOnly = {
      ...bank,
      question_text_vi: null,
      expected_answer_vi: null,
    };
    expect(resolveBankQuestion('vi', enOnly, '')).toEqual({
      questionText: 'EN text',
      expectedAnswer: 'EN answer',
    });
  });
});
