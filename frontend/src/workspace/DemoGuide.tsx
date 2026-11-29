const stops = [
  ['Existing Dharavi', 'Start with the actual Sentinel-2 image and the published Kumbhar Wada boundary.'],
  ['Neighbourhood massing', 'Rotate or zoom to inspect the detected footprints. Existing heights use a uniform illustrative assumption.'],
  ['Scenario inputs', 'Review the capital, construction crews and starter housing.'],
  ['Optimize', 'Run the actual solver and wait for independent verification.'],
  ['Redevelopment timeline', 'Play the verified periods. Track new housing, expenditure and available capital.'],
  ['Final masterplan', 'Review the concept envelopes selected by the verified schedule.'],
  ['Compare the same geography', 'Switch between Existing and Final on the map. The camera keeps its position.'],
  ['Construction cost shock', 'Apply a 25% cost increase to the verified original plan.'],
  ['Independent feasibility', 'Review housing, financing and construction checks for the active result.'],
] as const;

interface Props {
  index: number;
  onChange: (index: number) => void;
  onClose: () => void;
  action?: { label: string; disabled: boolean; invoke: () => void };
}

export function DemoGuide({ index, onChange, onClose, action }: Props) {
  const [title, description] = stops[index];
  return <section className="demo-guide" aria-label="Demonstration guide">
    <div className="demo-copy">
      <span>{index + 1} of {stops.length}</span>
      <strong>{title}</strong><p>{description}</p>
    </div>
    <div className="button-row">
      {action && <button className="primary" disabled={action.disabled} onClick={action.invoke}>{action.label}</button>}
      <button className="quiet" disabled={index === 0} onClick={() => onChange(index - 1)}>Back</button>
      <button className="secondary" onClick={() => index === stops.length - 1 ? onClose() : onChange(index + 1)}>
        {index === stops.length - 1 ? 'Done' : 'Continue'}
      </button>
      {index !== stops.length - 1 && <button className="quiet" onClick={onClose}>Close</button>}
    </div>
  </section>;
}
