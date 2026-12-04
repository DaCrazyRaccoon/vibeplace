import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { TemplateLink } from "@/components/map/TemplateLink";

const importTemplateCode = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/components/map/template-tool", () => ({ importTemplateCode }));

function Probe() {
  return <output data-testid="search">{useLocation().search}</output>;
}

const search = () => screen.getByTestId("search").textContent;

function open(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <TemplateLink />
      <Probe />
    </MemoryRouter>,
  );
}

describe("TemplateLink", () => {
  beforeEach(() => {
    importTemplateCode.mockClear();
  });

  it("opens the import preview for the code and takes it out of the URL", async () => {
    open("/?lat=45.5&lng=-73.5&zoom=14&template=ABCDEFGHIJ");
    await waitFor(() => expect(importTemplateCode).toHaveBeenCalledWith("ABCDEFGHIJ"));
    expect(importTemplateCode).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(search()).toBe("?lat=45.5&lng=-73.5&zoom=14"));
  });

  it("drops a malformed code without opening anything", async () => {
    open("/?lat=1&lng=2&template=%3Cscript%3E");
    await waitFor(() => expect(search()).toBe("?lat=1&lng=2"));
    expect(importTemplateCode).not.toHaveBeenCalled();
  });

  it("does nothing on a plain map link", () => {
    open("/?lat=1&lng=2&zoom=3");
    expect(importTemplateCode).not.toHaveBeenCalled();
    expect(search()).toBe("?lat=1&lng=2&zoom=3");
  });

  it("stays quiet when the template tool fails to load", async () => {
    importTemplateCode.mockRejectedValueOnce(new Error("offline"));
    open("/?template=ABCDEFGHIJ");
    await waitFor(() => expect(search()).toBe(""));
  });
});
