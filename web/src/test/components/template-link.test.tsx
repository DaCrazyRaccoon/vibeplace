import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { TemplateLink } from "@/components/map/TemplateLink";
import { useTemplates } from "@/templates/store";

const importCode = () => useTemplates.getState().importCode;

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
  it("opens the import preview for the code and takes it out of the URL", async () => {
    const openImport = vi.spyOn(useTemplates.getState(), "openImport");
    open("/?lat=45.5&lng=-73.5&zoom=14&template=ABCDEFGHIJ");
    await waitFor(() => expect(importCode()).toBe("ABCDEFGHIJ"));
    await waitFor(() => expect(search()).toBe("?lat=45.5&lng=-73.5&zoom=14"));
    expect(openImport).toHaveBeenCalledTimes(1);
    expect(openImport).toHaveBeenCalledWith("ABCDEFGHIJ");
  });

  it("drops a malformed code without opening anything", async () => {
    open("/?lat=1&lng=2&template=%3Cscript%3E");
    await waitFor(() => expect(search()).toBe("?lat=1&lng=2"));
    expect(importCode()).toBeNull();
  });

  it("drops a code of the wrong length", async () => {
    open("/?template=ABCDEFGHIJK");
    await waitFor(() => expect(search()).toBe(""));
    expect(importCode()).toBeNull();
  });

  it("does nothing on a plain map link", () => {
    open("/?lat=1&lng=2&zoom=3");
    expect(importCode()).toBeNull();
    expect(search()).toBe("?lat=1&lng=2&zoom=3");
  });

  it("does not reopen the dialog once the player closed it", async () => {
    open("/?template=ABCDEFGHIJ");
    await waitFor(() => expect(importCode()).toBe("ABCDEFGHIJ"));
    await waitFor(() => expect(search()).toBe(""));
    act(() => useTemplates.getState().closeImport());
    await act(async () => {});
    expect(importCode()).toBeNull();
  });
});
