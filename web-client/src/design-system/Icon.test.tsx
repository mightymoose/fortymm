import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Icon } from './Icon.tsx'

describe('Icon', () => {
  it('is an image named by its label', () => {
    render(<Icon name="clock" label="Clock" />)
    expect(screen.getByRole('img', { name: 'Clock' })).toBeInTheDocument()
  })

  it('turns when it spins', () => {
    render(<Icon name="refresh-cw" label="Syncing" spin />)
    expect(screen.getByRole('img', { name: 'Syncing' })).toHaveClass('fm-ic--spin')
  })

  it('does not turn by default', () => {
    render(<Icon name="refresh-cw" label="Syncing" />)
    expect(screen.getByRole('img', { name: 'Syncing' })).not.toHaveClass('fm-ic--spin')
  })

  it('is hidden without a label', () => {
    render(<Icon name="clock" />)
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})
