import { render, screen } from '@testing-library/react'
import { describe, expect, vi } from 'vitest'
import { it } from '../setupTests.ts'
import { type MatchSide, MatchRow } from './MatchRow.tsx'

const live: [MatchSide, MatchSide] = [
  { key: 'meera', name: 'Patel, Meera', games: 1, points: 9 },
  { key: 'jiho', name: 'Park, Ji-ho', games: 2, points: 1, isServing: true },
]

const final: [MatchSide, MatchSide] = [
  { key: 'lin', name: 'lin.chen', games: 3, outcome: 'won' },
  { key: 'meera', name: 'meera_p', games: 1, outcome: 'lost' },
]

const label = 'Patel, Meera vs Park, Ji-ho'

describe('MatchRow', () => {
  it('is an article named by its label', () => {
    render(<MatchRow state="live" label={label} sides={live} />)
    expect(screen.getByRole('article', { name: label })).toBeInTheDocument()
  })

  it('is no article without a label', () => {
    render(<MatchRow state="final" sides={final} />)
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
  })

  it('reads the sides with versus between them', () => {
    const { container } = render(<MatchRow state="final" sides={final} />)
    expect(container).toHaveTextContent(/^lin\.chen Games won: 3versusmeera_p Games won: 1$/)
  })

  it('names the games a side has won', () => {
    render(<MatchRow state="live" label={label} sides={live} />)
    expect(screen.getAllByText('Games won:')[0].parentElement).toHaveTextContent(/^Games won: 1$/)
  })

  it('names the points in the game in play', () => {
    render(<MatchRow state="live" label={label} sides={live} />)
    expect(screen.getByLabelText('1 point in this game')).toHaveTextContent('1')
  })

  it('marks the server', () => {
    render(<MatchRow state="live" label={label} sides={live} />)
    expect(screen.getByRole('img', { name: 'Serving' })).toBeInTheDocument()
  })

  it('shows no score for a match in conflict', () => {
    render(<MatchRow state="conflict" label={label} sides={live} />)
    expect(screen.queryByText('Games won:')).not.toBeInTheDocument()
  })

  it('shows no score for a final side without games', () => {
    render(
      <MatchRow
        state="final"
        sides={[
          { key: 'a', name: 'dkowalski' },
          { key: 'b', name: 'brave-heron-91tq' },
        ]}
      />,
    )
    expect(screen.queryByText('Games won:')).not.toBeInTheDocument()
  })

  it('makes the winning side strong', () => {
    render(<MatchRow state="final" sides={final} />)
    expect(screen.getByText('lin.chen').tagName).toBe('STRONG')
  })

  it('doesn’t make a pending side strong', () => {
    render(
      <MatchRow
        state="final"
        sides={[
          { key: 'lin', name: 'lin.chen', games: 3, outcome: 'pending' },
          { key: 'meera', name: 'meera_p', games: 1, outcome: 'pending' },
        ]}
      />,
    )
    expect(screen.getByText('lin.chen').tagName).not.toBe('STRONG')
  })

  it('shows the head line', () => {
    render(<MatchRow state="final" head="Official" sides={final} />)
    expect(screen.getByText('Official')).toBeInTheDocument()
  })

  it('shows the note', () => {
    render(<MatchRow state="final" sides={final} note="Replaced an earlier result of 2–3." />)
    expect(screen.getByText('Replaced an earlier result of 2–3.')).toBeInTheDocument()
  })

  it('has no Game scores button without onGameScoresToggle', () => {
    render(<MatchRow state="live" label={label} sides={live} />)
    expect(screen.queryByRole('button', { name: 'Game scores' })).not.toBeInTheDocument()
  })

  it('calls onGameScoresToggle when Game scores is pressed', async ({ user }) => {
    const onGameScoresToggle = vi.fn()
    render(
      <MatchRow state="live" label={label} sides={live} onGameScoresToggle={onGameScoresToggle} />,
    )
    await user.click(screen.getByRole('button', { name: 'Game scores' }))
    expect(onGameScoresToggle).toHaveBeenCalledOnce()
  })

  it('says whether the game scores are expanded', () => {
    render(
      <MatchRow
        state="live"
        label={label}
        sides={live}
        isGameScoresExpanded
        onGameScoresToggle={() => {}}
      >
        11–7, 9–11
      </MatchRow>,
    )
    expect(screen.getByRole('button', { name: 'Game scores' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  it('shows the game scores when expanded', () => {
    render(
      <MatchRow
        state="live"
        label={label}
        sides={live}
        isGameScoresExpanded
        onGameScoresToggle={() => {}}
      >
        11–7, 9–11
      </MatchRow>,
    )
    expect(screen.getByText('11–7, 9–11')).toBeInTheDocument()
  })

  it('hides the game scores when collapsed', () => {
    render(
      <MatchRow state="live" label={label} sides={live} onGameScoresToggle={() => {}}>
        11–7, 9–11
      </MatchRow>,
    )
    expect(screen.queryByText('11–7, 9–11')).not.toBeInTheDocument()
  })
})
