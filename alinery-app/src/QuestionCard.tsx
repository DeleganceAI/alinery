// The card above the composer while a session's agent waits on alinery_ask_user: one question at a time, its options,
// and a row to type another answer. The composer below stays as it is; a message sent from there also answers, because
// the daemon clears the wait on any user message.
//
// The whole card can be driven from the keyboard: one row is always selected (the agent's recommendation, else the
// first), up and down move it, Enter takes it and goes on, left and right flip between questions.
import { Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { type AskedQuestion, formatAnswers } from "./questionAnswers";

/** Where the reader is in one ask. Shared by every card showing that ask (the rollout's and the session tab's), so they move together. */
type Progress = { index: number; answers: (string | undefined)[]; row: number; own: string; collapsed?: boolean };
// ponytail: never pruned. An entry is a few bytes per ask and is gone on reload; keeping it also keeps the place if a send fails.
const progress = new Map<string, Progress>();
const watchers = new Set<() => void>();
/** How long a picked option stays on screen, filled and checked, before the card moves on. */
const PICK_BEAT_MS = 180;
const watch = (changed: () => void) => {
  watchers.add(changed);
  return () => void watchers.delete(changed);
};

export function QuestionCard({
  id,
  questions,
  mark,
  asker,
  busy,
  autoFocus = true,
  onSend,
}: {
  /** The ask's id: a new one starts over. */
  id: string;
  questions: AskedQuestion[];
  /** The asking session's bubble, in the rollout. */
  mark?: ReactNode;
  /** The asking session's step and name, in the rollout. */
  asker?: string;
  busy: boolean;
  /** False where the card shows beside a list that owns the keyboard: Tab reaches it instead. */
  autoFocus?: boolean;
  onSend: (text: string) => void;
}) {
  /** The row a question opens on: its answer if it has one, else the recommendation, else the first. The row after the options is the typed answer. */
  const startRow = (i: number, given: (string | undefined)[]) => {
    const q = questions[i];
    if (!q) return 0;
    const chosen = q.options.findIndex((o) => o.label === given[i]);
    if (chosen >= 0) return chosen;
    if (given[i]?.trim()) return q.options.length;
    return Math.max(
      0,
      q.options.findIndex((o) => o.recommended),
    );
  };
  const { index, answers, row, own, collapsed } = useSyncExternalStore(watch, () => {
    let at = progress.get(id);
    if (!at) {
      at = { index: 0, answers: [], row: startRow(0, []), own: "" };
      progress.set(id, at);
    }
    return at;
  });
  // Onto the record as it stands, not as this render saw it: a handler from the last render (a focus that lands before
  // the next question is drawn, the beat's timer) would otherwise write the previous question back.
  const set = (change: Partial<Progress>) => {
    progress.set(id, { index, answers, row, own, ...progress.get(id), ...change });
    for (const changed of watchers) changed();
  };
  const card = useRef<HTMLElement>(null);
  const ownInput = useRef<HTMLInputElement>(null);
  // A pick shows as chosen for a beat before the next question replaces it; keys wait meanwhile.
  const advancing = useRef<{ timer: ReturnType<typeof setTimeout>; now: () => void }>(undefined);
  useEffect(() => () => clearTimeout(advancing.current?.timer), []);
  // The card keeps the height of the tallest question seen, so the dots and buttons stay under the pointer while flipping.
  const [height, setHeight] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again for each question
  useLayoutEffect(() => {
    const now = card.current?.offsetHeight ?? 0;
    if (now > height) setHeight(now);
  }, [index]);

  // Keys reach the card only while it has focus. Take it when the card appears, unless the reader is mid-message.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the card appears
  useEffect(() => {
    if (!autoFocus) return;
    const at = document.activeElement;
    if ((at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement) && at.value) return;
    (questions[0]?.options.length ? card.current : ownInput.current)?.focus();
  }, []);

  const question = questions[index];
  if (!question) return null;
  const ownRow = question.options.length;
  const last = index === questions.length - 1;
  const answered = (i: number) => Boolean(answers[i]?.trim());
  const focusRow = (i: number, r: number) => (r === (questions[i]?.options.length ?? 0) ? ownInput : card).current?.focus();
  const title = asker ? `${asker} asks` : "The agent asks";
  const count = questions.length > 1 && (
    <span className="question-card-count">
      {index + 1} of {questions.length}
    </span>
  );

  // Collapsed, the card is one line, so the conversation above it can be read; the answers so far are kept.
  if (collapsed) {
    return (
      <div className="question-card collapsed">
        {mark}
        <button
          type="button"
          className="question-card-expand"
          aria-expanded={false}
          onClick={() => {
            set({ collapsed: false });
            requestAnimationFrame(() => {
              card.current?.scrollIntoView?.({ block: "nearest" });
              focusRow(index, row);
            });
          }}
        >
          <ChevronRight size={14} strokeWidth={2} aria-hidden="true" />
          <span className="question-card-asker">
            {title}: <span className="question-card-peek">{question.question}</span>
          </span>
          {count}
        </button>
      </div>
    );
  }

  const go = (next: number, given = answers) => {
    if (next < 0 || next >= questions.length) return;
    // A dot or an arrow clicked during a pick's beat wins: the beat must not then carry the card on from where it was.
    clearTimeout(advancing.current?.timer);
    advancing.current = undefined;
    const r = startRow(next, given);
    const kept = given[next];
    set({ index: next, answers: given, row: r, own: kept && !questions[next]?.options.some((o) => o.label === kept) ? kept : "" });
    focusRow(next, r);
  };
  const move = (r: number) => {
    if (r < 0 || r > ownRow) return;
    set({ row: r });
    focusRow(index, r);
  };
  const send = (given: (string | undefined)[]) => {
    if (given.some((a) => a?.trim())) onSend(formatAnswers(questions, given));
  };
  /** Take an option. A click on the last question only marks it; Enter there also sends. */
  const pick = (r: number, thenSend: boolean) => {
    const option = question.options[r];
    if (!option || advancing.current) return;
    const next = [...answers];
    next[index] = option.label;
    set({ answers: next, own: "", row: r });
    if (!last) {
      const now = () => {
        clearTimeout(advancing.current?.timer);
        advancing.current = undefined;
        go(index + 1, next);
      };
      advancing.current = { timer: setTimeout(now, PICK_BEAT_MS), now };
    } else if (thenSend) send(next);
    else card.current?.focus();
  };

  return (
    <section
      ref={card}
      tabIndex={autoFocus ? -1 : 0}
      className="question-card"
      style={height ? { minHeight: height } : undefined}
      aria-label={title}
      onKeyDown={(event) => {
        // A key during the beat is not lost: the card moves on at once and the key is played again on the next question.
        if (advancing.current && !event.repeat) {
          const key = event.key;
          advancing.current.now();
          event.preventDefault();
          requestAnimationFrame(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
          return;
        }
        if (busy || advancing.current || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
        const typing = event.target === ownInput.current;
        // A focused button (a dot, an arrow, Send) keeps its own Enter and Space.
        if (!typing && event.target !== card.current && (event.key === "Enter" || event.key === " ")) return;
        if (event.key === "ArrowDown") move(row + 1);
        else if (event.key === "ArrowUp") move(row - 1);
        // In the answer row the arrows move the caret, once there is text to move in.
        else if (event.key === "ArrowLeft" && !(typing && own)) go(index - 1);
        else if (event.key === "ArrowRight" && !(typing && own)) go(index + 1);
        else if (event.key === "Enter") {
          if (row < ownRow) pick(row, true);
          else if (last) send(answers);
          else go(index + 1);
        } else if (!typing && question.options[Number(event.key) - 1]) pick(Number(event.key) - 1, false);
        else return;
        event.preventDefault();
      }}
    >
      <div className="question-card-head">
        {mark}
        <span className="question-card-asker">{title}</span>
        {count}
        <button type="button" className="question-card-flip" aria-label="Collapse question" aria-expanded onClick={() => set({ collapsed: true })}>
          <ChevronDown size={14} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>
      <p className="question-card-question" aria-live="polite">
        {question.question}
      </p>
      <div className="question-card-options">
        {question.options.map((option, i) => (
          <button
            // The question is part of the key so the next question's rows are new ones: a reused row would fade the last
            // pick's fill out on an option nobody chose.
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed list, and two options may read the same
            key={`${index}-${i}`}
            type="button"
            tabIndex={-1}
            aria-pressed={answers[index] === option.label}
            data-selected={i === row || undefined}
            // The pointer moves the ring like the arrow keys do, so there is only ever one.
            onMouseMove={() => row !== i && !advancing.current && set({ row: i })}
            className="question-card-option"
            disabled={busy}
            onClick={() => pick(i, false)}
          >
            {i < 9 && <kbd>{i + 1}</kbd>}
            <span className="question-card-text">
              <span className="question-card-label">
                {option.label}
                {option.recommended && <span className="question-card-tag">Recommended</span>}
              </span>
              {option.description && <span className="question-card-detail">{option.description}</span>}
            </span>
            {answers[index] === option.label && <Check size={14} strokeWidth={2} aria-label="Chosen" />}
          </button>
        ))}
        <input
          ref={ownInput}
          className="question-card-own"
          data-selected={row === ownRow || undefined}
          value={own}
          disabled={busy}
          placeholder={question.options.length > 0 ? "Or type your own answer" : "Type your answer"}
          aria-label="Your own answer"
          onFocus={() => {
            // go() focuses this input before the next question is drawn, so the row is read from the record, not this render.
            const at = progress.get(id);
            const typed = questions[at?.index ?? index]?.options.length ?? 0;
            if (at?.row !== typed) set({ row: typed });
          }}
          onChange={(event) => {
            // The typed text is the answer as it stands, so flipping away keeps it.
            const next = [...answers];
            next[index] = event.target.value;
            set({ answers: next, own: event.target.value });
          }}
        />
      </div>
      <div className="question-card-foot">
        {questions.length > 1 && (
          <nav className="question-card-pager" aria-label="Questions">
            <button type="button" className="question-card-flip" aria-label="Previous question" disabled={index === 0} onClick={() => go(index - 1)}>
              <ChevronLeft size={14} strokeWidth={2} aria-hidden="true" />
            </button>
            {questions.map((q, i) => (
              <button
                // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed for the card's life, and two questions may read the same
                key={i}
                type="button"
                className="question-card-dot"
                title={q.question}
                aria-label={`Question ${i + 1}${answered(i) ? ", answered" : ""}`}
                aria-current={i === index ? "step" : undefined}
                data-answered={answered(i) || undefined}
                onClick={() => go(i)}
              />
            ))}
            <button type="button" className="question-card-flip" aria-label="Next question" disabled={last} onClick={() => go(index + 1)}>
              <ChevronRight size={14} strokeWidth={2} aria-hidden="true" />
            </button>
          </nav>
        )}
        <span className="question-card-hint">↑↓ choose · Enter confirm · or reply below to skip</span>
        {last ? (
          <button type="button" className="btn primary small" disabled={busy || !answers.some((a) => a?.trim())} onClick={() => send(answers)}>
            {questions.length > 1 ? "Send answers" : "Send answer"}
          </button>
        ) : (
          <button type="button" className="btn small" onClick={() => go(index + 1)}>
            Next question
          </button>
        )}
      </div>
    </section>
  );
}
