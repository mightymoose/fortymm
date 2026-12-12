import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useId } from 'react'
import { useForm } from 'react-hook-form'
import { Button } from '../../design-system/Button.tsx'
import { Card } from '../../design-system/Card.tsx'
import { Icon } from '../../design-system/Icon.tsx'
import {
  refusalOf,
  refusalPath,
  scoreDefaults,
  scoreSchema,
  type Score,
  type ScoreValues,
} from './ScoreForm/score-schema.ts'

const sides = [
  { side: 'yours', name: 'You', label: 'Your score' },
  { side: 'theirs', name: 'Opponent', label: 'Opponent’s score' },
] as const

// One game's final score, after the older build's score pad: you on the left, VS, the opponent on
// the right, each a big plain field in the number font with a dimmed 0 that goes while it has
// focus. Your field has focus as the form opens.
//
// One error line, from the first submit on: the rules' reason a score can't be a game's, marking
// both fields, or "Enter both scores" on the empty ones. React Hook Form checks again only the
// field that changed, so the reason, which is the pair's, is checked again on each change.
export function ScoreForm({ game, onSave }: { game: number; onSave: (score: Score) => void }) {
  const {
    clearErrors,
    formState: { errors, isSubmitted },
    getValues,
    handleSubmit,
    register,
    setError,
    setFocus,
  } = useForm<ScoreValues, unknown, Score>({
    resolver: zodResolver(scoreSchema),
    defaultValues: scoreDefaults,
  })
  const errorId = useId()

  useEffect(() => {
    setFocus('yours')
  }, [setFocus])

  const refused = errors.root !== undefined
  const message = errors.root?.message ?? errors.yours?.message ?? errors.theirs?.message

  function recheckRefusal() {
    if (!isSubmitted) return
    const reason = refusalOf(getValues())
    if (reason === undefined) clearErrors(refusalPath)
    else setError(refusalPath, { type: 'custom', message: reason })
  }

  return (
    <form aria-label={`Game ${game} score`} noValidate onSubmit={handleSubmit(onSave)}>
      <Card
        footer={
          <Button variant="primary" size="lg" type="submit" isBlock>
            Save game
          </Button>
        }
      >
        <div className="scoring__pad">
          {sides.map(({ side, name, label }) => (
            <div key={side} className={`scoring__side scoring__side--${side}`}>
              <span className="scoring__name" aria-hidden="true">
                {name}
              </span>
              <div className="scoring__field">
                <input
                  {...register(side, { onChange: recheckRefusal })}
                  className="fm-input fm-input--num scoring__input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="0"
                  aria-label={label}
                  aria-invalid={refused || errors[side] !== undefined || undefined}
                  aria-describedby={message === undefined ? undefined : errorId}
                />
              </div>
            </div>
          ))}
          <span className="scoring__vs" aria-hidden="true">
            VS
          </span>
        </div>
        {message !== undefined && (
          <p id={errorId} className="fm-error" role="alert">
            <Icon name="circle-alert" />
            <span>{message}</span>
          </p>
        )}
      </Card>
    </form>
  )
}
