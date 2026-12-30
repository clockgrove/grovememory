/** Both the automatic session judge and the historical comparison use the panel. */
export function judgingCost(steps: Record<string, number>) {
  return (steps.sessions ?? 0) + (steps.corrections ?? 0);
}
