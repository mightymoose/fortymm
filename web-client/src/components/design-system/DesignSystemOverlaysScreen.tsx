import { Button } from '../../design-system/Button.tsx'
import { Icon } from '../../design-system/Icon.tsx'
import './showcase.css'
import { ShowcaseExample } from './ShowcaseExample.tsx'
import { StaticMenu } from './StaticMenu.tsx'
import { StaticMenuItem } from './StaticMenuItem.tsx'
import { StaticTooltip } from './StaticTooltip.tsx'

// The design system's Overlays board (requirements/design-system/reference/Overlays.dc.html), up
// to its Menu. Text is copied from the board. As on the board, everything is drawn open in place,
// and the buttons do nothing when pressed.
export function DesignSystemOverlaysScreen() {
  return (
    <main className="doc" data-testid="page-overlays">
      <section className="doc-cat" data-testid="section-overlays">
        <h2>Overlays</h2>
        <p>
          The only things with a shadow. Each has a clear way out: Esc, the backdrop, or a button.
          Drawn open in place here so each can be captured without interaction.
        </p>
        <ShowcaseExample
          testId="ex-tooltip"
          title="Tooltip"
          description="Dark surface, 13px sentence case, wraps past 280px. Appears on hover and keyboard focus; Esc hides it. Supplementary only."
        >
          <div className="doc-row" style={{ alignItems: 'flex-start', gap: 40 }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
              <Button variant="secondary" isIconOnly aria-label="Print score sheet">
                <Icon name="list" />
              </Button>
              <StaticTooltip>Print score sheet</StaticTooltip>
            </div>
            <div
              style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}
              data-testid="tooltip-trigger"
            >
              <Button variant="secondary" className="is-focus">
                Move to free table
              </Button>
              <StaticTooltip maxWidth={280}>
                Moves this match to the next free table and tells both players. Their rest times are
                kept.
              </StaticTooltip>
            </div>
          </div>
          <p className="doc-vo">Visual only</p>
        </ShowcaseExample>
        <ShowcaseExample
          testId="ex-dialog"
          title="Dialog"
          description={`States the consequence, offers the safe choice first. Esc, the backdrop and "Keep in draw" all close it; focus returns to the trigger.`}
        >
          <div
            className="backdrop"
            style={{ height: 300, alignItems: 'center', justifyContent: 'center' }}
          >
            <div
              className="fm-dialog"
              role="dialog"
              aria-labelledby="dlgt"
              data-testid="dialog-withdraw"
            >
              <h2 id="dlgt">Withdraw Okafor-Adeyemi from the draw?</h2>
              <p>
                Johansen-Whitfield advances to the quarterfinal. This can't be undone once her next
                match starts.
              </p>
              <div className="fm-dialog__actions">
                <Button variant="secondary" className="is-focus">
                  Keep in draw
                </Button>
                <Button variant="danger-solid">Withdraw</Button>
              </div>
            </div>
          </div>
          <p className="doc-vo">Visual only · backdrop rgba(11, 13, 18, 0.72)</p>
        </ShowcaseExample>
        <ShowcaseExample
          testId="ex-menu"
          title="Menu"
          description="Destructive items last, in red, after a divider. Hovered item shown on the second row."
        >
          <StaticMenu label="Match actions">
            <StaticMenuItem>Edit match</StaticMenuItem>
            <StaticMenuItem isHovered>Move to another table</StaticMenuItem>
            <StaticMenuItem hint="⌘P">Print score sheet</StaticMenuItem>
            <hr />
            <StaticMenuItem isDanger>Remove from schedule</StaticMenuItem>
          </StaticMenu>
          <p className="doc-vo">Visual only</p>
        </ShowcaseExample>
      </section>
    </main>
  )
}
