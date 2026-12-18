/** components/map/AllianceCrest.tsx: the level 10 crest beside an alliance name. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { AllianceCrest } from "@/components/map/AllianceCrest";
import { resetTopAlliances } from "@/components/map/top-alliances";
import { apiMock, resetApiMock } from "./helpers/api-mock";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());

describe("AllianceCrest", () => {
  beforeEach(() => {
    resetApiMock();
    resetTopAlliances();
    apiMock.getTopAlliances.mockResolvedValue({ alliances: [{ id: 7, name: "Night Owls" }] });
  });

  it("shows for a top-level alliance by id or by name, once for many names", async () => {
    render(
      <>
        <AllianceCrest id={7} />
        <AllianceCrest name="Night Owls" />
        <AllianceCrest id={8} name="Day Larks" />
      </>,
    );
    expect(await screen.findAllByTitle("Level 10 alliance")).toHaveLength(2);
    expect(apiMock.getTopAlliances).toHaveBeenCalledTimes(1);
  });

  it("shows nothing when the list cannot be read", async () => {
    apiMock.getTopAlliances.mockRejectedValue(new Error("down"));
    render(<AllianceCrest id={7} />);
    await Promise.resolve();
    expect(screen.queryByTitle("Level 10 alliance")).toBeNull();
  });
});
