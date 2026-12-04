// What an agent asked through alinery_ask_user (the Session entity's wait), and the one message its answers go back as.

export type AskedQuestion = { question: string; options: { label: string; description: string; recommended: boolean }[] };

const RECOMMENDED = /\s*\(recommended\)\s*$/i;
/** An option as the card shows it. An agent that wrote "(recommended)" into the label instead of setting the flag still gets the ring. */
export function askedOption(o: { label: string; description: string; recommended: boolean }): AskedQuestion["options"][number] {
  return { label: o.label.replace(RECOMMENDED, ""), description: o.description, recommended: o.recommended || RECOMMENDED.test(o.label) };
}

/** The reply the agent reads: each question with its answer, in order. A question left blank says so. */
export function formatAnswers(questions: AskedQuestion[], answers: (string | undefined)[]): string {
  const answer = (i: number) => answers[i]?.trim() || "(no answer)";
  if (questions.length === 1) return answer(0);
  return questions.map((q, i) => `Q: ${q.question}\nA: ${answer(i)}`).join("\n\n");
}
