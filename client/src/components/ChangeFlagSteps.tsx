// A finished booking change can leave a schedule conflict, a possible late fee or money on the booking (owner-approved
// 2026-12-30, "turn hidden warnings into visible steps"): the step, with its answers as buttons. One tap records the answer
// and, when it was the last thing on the card, closes it. Nothing is ever charged from here.
import { CHANGE_FLAG_ANSWERS, changeFlagOf, type ChangeFlagDecision } from "@shared/claudeCustomerTasks";
import { CardButton } from "@/baseboard/BoardCard";

type Answer = (stepId: string, decision: ChangeFlagDecision) => void;
/** The answers for this step; none for an ordinary step. */
export const flagAnswers = (stepId: string) => { const flag = changeFlagOf(stepId); return flag ? CHANGE_FLAG_ANSWERS[flag.kind] : []; };

/** The answers, under the step in the task popup. */
export function FlagAnswers({ stepId, title, disabled, onAnswer }: { stepId: string; title: string; disabled: boolean; onAnswer: Answer }) {
  const answers = flagAnswers(stepId);
  return answers.length ? <div className="cct-flag-answers">{answers.map(({ decision, label }) => <button key={decision} type="button" disabled={disabled}
    aria-label={`${label}: ${title}`} onClick={() => onAnswer(stepId, decision)}>{label}</button>)}</div> : null;
}

/** The step on the board card. */
export function OpenFlag({ step, disabled, onAnswer }: { step: { id: string; title: string }; disabled: boolean; onAnswer: Answer }) {
  return <div className="bcd-flag"><p className="bcd-fine">{step.title}</p>
    <div className="bcd-flag-answers">{flagAnswers(step.id).map(({ decision, label }) => <CardButton key={decision} disabled={disabled}
      aria-label={`${label}: ${step.title}`} onClick={() => onAnswer(step.id, decision)}>{label}</CardButton>)}</div></div>;
}
