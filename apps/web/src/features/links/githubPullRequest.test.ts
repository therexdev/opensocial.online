import { describe, expect, it } from "vitest";
import { githubPullRequest, pullRequestDetails } from "./githubPullRequest";

describe("GitHub PR URL parsing", () => {
  it.each(["", "/", "/files", "/commits?diff=split", "/checks#status"])("supports a public PR URL ending in %s", suffix => {
    expect(githubPullRequest(`https://github.com/Owner/repo-name/pull/73${suffix}`))
      .toMatchObject({ owner: "Owner", repo: "repo-name", number: 73, url: "https://github.com/Owner/repo-name/pull/73" });
  });
  it.each([
    "http://github.com/Owner/repo/pull/73",
    "https://github.com.example/Owner/repo/pull/73",
    "https://username@github.com/Owner/repo/pull/73",
    "https://github.com/Owner/../pull/73",
    "https://github.com/Owner/repo%2fother/pull/73",
    "https://github.com/Owner/repo/issues/73",
    "https://github.com/Owner/repo/pull/0",
    "https://github.com/Owner/repo/pull/9007199254740992",
  ])("does not recognize %s", url => expect(githubPullRequest(url)).toBeUndefined());
});

it("only renders known PR state, login and integer statistics", () => {
  expect(pullRequestDetails({ state: "unknown" })).toBeUndefined();
  expect(pullRequestDetails({ state: "open", author: "<img>", additions: "1", deletions: -1, changedFiles: 1 }))
    .toEqual({ state: "open", changedFiles: 1 });
});
