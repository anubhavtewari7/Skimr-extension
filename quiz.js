import { shuffle } from './util.js';

const GENERIC_DISTRACTORS = [
  'It is a secondary variable not directly examined in the text.',
  'No clear relationship was established by the author.',
  'It represents an alternative condition that is not discussed.',
  'The text leaves this point unresolved.'
];

/**
 * Build multiple-choice questions from flashcards.
 * Every question gets up to 4 unique options and exactly one correct option.
 */
export function generateMcqQuestions(flashcards, summaryPoints = [], rng = Math.random) {
  if (!Array.isArray(flashcards) || flashcards.length === 0) return [];

  return flashcards.map(fc => {
    const correctAnswer = fc.a;
    const seen = new Set([correctAnswer]);
    const pool = [];
    for (const candidate of [
      ...flashcards.map(f => f.a),
      ...summaryPoints,
      ...GENERIC_DISTRACTORS
    ]) {
      if (candidate && !seen.has(candidate)) {
        seen.add(candidate);
        pool.push(candidate);
      }
    }
    // Prefer other flashcard answers, then summary points, then generic filler.
    const distractors = shuffle(pool.slice(0, Math.max(3, flashcards.length - 1)), rng).slice(0, 3);
    const options = shuffle([correctAnswer, ...distractors], rng);
    return {
      question: fc.q,
      options,
      correctIndex: options.indexOf(correctAnswer),
      correctAnswer
    };
  });
}
