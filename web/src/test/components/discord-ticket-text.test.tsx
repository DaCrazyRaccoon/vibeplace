import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DiscordEmbedView, DiscordFileView } from "@/components/staff/DiscordMedia";
import { DiscordText } from "@/components/staff/DiscordText";
import type { DiscordFile } from "@/api/types";
import { apiMock, resetApiMock } from "./helpers/api-mock";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());

beforeEach(() => {
  resetApiMock();
  apiMock.discordFileUrl.mockImplementation((key: string) => `/files/${key}`);
});

const html = (text: string) => render(<DiscordText text={text} />).container.firstElementChild!;
const file = (over: Partial<DiscordFile>): DiscordFile => ({ key: "a-1", name: "x", type: "image/png", size: 2048, state: "ok", ...over });

describe("DiscordText", () => {
  it("shows formatting, nested and over several lines", () => {
    const el = html("**bold _both_** ~~old~~ __under__ `a*b*c`\n*two\nlines*");
    expect(el.querySelector("strong em")).toHaveTextContent("both");
    expect(el.querySelector("s")).toHaveTextContent("old");
    expect(el.querySelector("u")).toHaveTextContent("under");
    expect(el.querySelector("code")).toHaveTextContent("a*b*c");
    expect(el.lastElementChild).toHaveTextContent("two lines");
  });

  it("leaves names with underscores, escapes and lone stars alone", () => {
    expect(html("snake_case_name \\*not\\* 2 * 3 * 4").textContent).toBe("snake_case_name *not* 2 * 3 * 4");
  });

  it("shows quotes, headings, lists and code blocks", () => {
    const el = html("# Title\n> one\n> two\n- item\n```js\nlet a = '**';\n```\nafter");
    expect(el.querySelector("blockquote")!.textContent).toBe("one\ntwo");
    expect(el.querySelector("pre")!.textContent).toBe("let a = '**';");
    expect(el).toHaveTextContent("Title");
    expect(el).toHaveTextContent("after");
  });

  it("links web addresses only and never renders markup from the message", () => {
    const el = html("see https://a.test/x. <https://b.test> [here](https://c.test/y) [bad](javascript:alert(1)) <img src=x onerror=alert(1)>");
    expect([...el.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["https://a.test/x", "https://b.test", "https://c.test/y"]);
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("shows custom emojis from the site's copy, larger when alone, by name when the copy is gone", () => {
    const { container } = render(<DiscordText text="hi <:pepe:444444444444444441> <a:dance:444444444444444442>" />);
    const [pepe, dance] = container.querySelectorAll("img");
    expect(pepe).toHaveAttribute("src", "/files/e-444444444444444441");
    expect(dance).toHaveAttribute("alt", ":dance:");
    expect(pepe).toHaveClass("size-5");
    fireEvent.error(pepe!);
    expect(container).toHaveTextContent("hi :pepe:");
    expect(html("<:pepe:444444444444444441>").querySelector("img")).toHaveClass("size-10");
  });

  it("hides a spoiler until it is opened and shows Discord times", () => {
    const el = html("||secret|| <t:1766300000:R>");
    expect(el).not.toHaveTextContent("secret");
    fireEvent.click(el.querySelector("button")!);
    expect(el).toHaveTextContent("secret");
    expect(el.querySelector("time")).toHaveAttribute("dateTime", "2025-12-21T06:53:20.000Z");
  });

  it("stays fast on hostile text", () => {
    const start = performance.now();
    html("*a".repeat(2000));
    html("||".repeat(1999));
    html("[".repeat(4000));
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("Discord files", () => {
  it("shows pictures, videos and voice messages, and offers the rest as a download", () => {
    const { container } = render(
      <>
        <DiscordFileView file={file({ key: "a-1", name: "a.png" })} />
        <DiscordFileView file={file({ key: "a-2", name: "b.mp4", type: "video/mp4" })} />
        <DiscordFileView file={file({ key: "a-3", name: "voice.ogg", type: "audio/ogg" })} />
        <DiscordFileView file={file({ key: "a-4", name: "log.txt", type: "text/plain" })} />
        <DiscordFileView file={file({ key: "a-5", name: "evil.svg", type: "image/svg+xml" })} />
      </>,
    );
    expect(screen.getByAltText("a.png")).toHaveAttribute("src", "/files/a-1");
    expect(container.querySelector("video")).toHaveAttribute("src", "/files/a-2");
    expect(container.querySelector("audio")).toHaveAttribute("src", "/files/a-3");
    expect(screen.getByRole("link", { name: /log\.txt/ })).toHaveAttribute("download", "log.txt");
    expect(container.querySelectorAll("img")).toHaveLength(1);
  });

  it("says why a file is not there, and hides spoiler files", () => {
    render(
      <>
        <DiscordFileView file={file({ name: "big.mp4", state: "large" })} />
        <DiscordFileView file={file({ name: "old.png", state: "missing" })} />
        <DiscordFileView file={file({ name: "s.png", spoiler: true })} />
      </>,
    );
    expect(screen.getByText("big.mp4 is too large to copy")).toBeInTheDocument();
    expect(screen.getByText("old.png is no longer available")).toBeInTheDocument();
    expect(screen.queryByAltText("s.png")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show spoiler" }));
    expect(screen.getByAltText("s.png")).toBeInTheDocument();
  });

  it("plays a GIF link silently and shows a link preview", () => {
    const base = { title: null, url: null, description: null, fields: [], footer: null, gif: false, file: null };
    const { container } = render(
      <>
        <DiscordEmbedView embed={{ ...base, gif: true, file: file({ type: "video/mp4" }) }} />
        <DiscordEmbedView embed={{ ...base, title: "A page", url: "https://a.test", description: "**about** it" }} />
      </>,
    );
    expect(container.querySelector("video")).toHaveProperty("muted", true);
    expect(screen.getByRole("link", { name: "A page" })).toHaveAttribute("href", "https://a.test");
  });
});
