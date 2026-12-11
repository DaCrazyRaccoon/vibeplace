/**
 * Dev-only stress dataset switch for the mock API (break-ui): "?data=worst"
 * in the URL wins and is remembered; otherwise the stored choice. Always
 * "demo" in tests and outside the dev server.
 */
export type MockDataset = "demo" | "worst" | "empty" | "one" | "huge";
export const MOCK_DATASETS: readonly MockDataset[] = ["demo", "worst", "empty", "one", "huge"];
export const DATASET_KEY = "openplace:mock:dataset";

function readDataset(): MockDataset {
  if (!import.meta.env.DEV || import.meta.env.MODE === "test") return "demo";
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("data") as MockDataset | null;
    if (fromUrl && MOCK_DATASETS.includes(fromUrl)) {
      window.localStorage.setItem(DATASET_KEY, fromUrl);
      return fromUrl;
    }
    const stored = window.localStorage.getItem(DATASET_KEY) as MockDataset | null;
    if (stored && MOCK_DATASETS.includes(stored)) return stored;
  } catch {
    /* storage blocked */
  }
  return "demo";
}

/** The dataset this page load runs with. */
export const MOCK_DATASET: MockDataset = readDataset();
