/**
 * Stand-ins for the lazily loaded pages of App.tsx. The route-table test
 * checks which page a path reaches and which guard stands in front of it,
 * so every page renders only its name. `stubControl.throwIn` makes one page
 * throw during render (error-boundary test).
 *
 *   vi.mock("@/pages/StorePage", async () => (await import("./page-stubs")).stubPage("StorePage"));
 */
export const stubControl: { throwIn: string | null; error: Error | null } = { throwIn: null, error: null };

export function stubPage(name: string) {
  function StubPage() {
    if (stubControl.throwIn === name) throw stubControl.error ?? new Error(`${name} failed to render`);
    return <p data-testid="page">{name}</p>;
  }
  return { default: StubPage };
}
