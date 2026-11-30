const stops = [
  ['1 · The real neighbourhood', 'Start with Kumbhar Wada grounded in real Sentinel-2 imagery, Google Open Buildings V3 footprints, and surrounding OpenStreetMap roads and railway context.'],
  ['2 · Existing urban density', 'Inspect the 3D existing massing (1,785 study footprints + 2,020 OSM context buildings). Occupied blocks cannot be cleared without compatible replacement homes.'],
  ['3 · Planning assumptions', 'Review configured capital, construction crews, starter homes by category, and construction cost assumptions before solving.'],
  ['4 · Mathematical intelligence', 'Execute the live CP-SAT optimizer and independent event-replay verifier through the local worker queue.'],
  ['5 · Physical transformation', 'Play the verified construction sequence. Watch site clearance, progressive vertical rise, and unlocked housing capacity period by period.'],
  ['6 · Before & after masterplan', 'Compare the existing neighbourhood and the completed masterplan side by side from the exact same synchronized 3D camera.'],
  ['7 · Mathematical advantage', 'Inspect executed greedy baseline benchmarks showing why short-sighted heuristics hit financial deadlock while CP-SAT stays solvent.'],
  ['8 · Adaptive cost shock', 'Inject a +25% construction cost increase mid-plan, freezing prior commitments while rescheduling remaining blocks.'],
  ['9 · Feasibility & scope', 'Inspect the category-grouped independent verification report, distinguishing verified constraints from unmodelled external factors.'],
] as const;

interface Props {
  index: number;
  onChange: (index: number) => void;
  onClose: () => void;
  action?: { label: string; disabled: boolean; invoke: () => void };
}

export function DemoGuide({ index, onChange, onClose, action }: Props) {
  const [title, description] = stops[index];
  return (
    <section className="demo-guide" aria-label="Demonstration guide">
      <div className="demo-copy">
        <span>Scene {index + 1} / {stops.length}</span>
        <strong>{title}</strong>
        <p>{description}</p>
      </div>
      <div className="button-row">
        {action && (
          <button className="primary" disabled={action.disabled} onClick={action.invoke}>
            {action.label}
          </button>
        )}
        <button className="quiet" disabled={index === 0} onClick={() => onChange(index - 1)}>
          Back
        </button>
        <button className="secondary" onClick={() => (index === stops.length - 1 ? onClose() : onChange(index + 1))}>
          {index === stops.length - 1 ? 'Done' : 'Next scene'}
        </button>
        {index !== stops.length - 1 && (
          <button className="quiet" onClick={onClose}>
            Close
          </button>
        )}
      </div>
    </section>
  );
}
