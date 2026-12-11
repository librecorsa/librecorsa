/**
 * Downloadable-file guard (`.github/scripts/attachment_guard.mjs`): which links count as a risky download, who is
 * exempt, how bodies are redacted, and which GitHub calls each event makes, against a recorded fake client.
 * The first fixture is the 29 Nov 2026 spam reply on #278 (inteluhdlag.zip).
 *
 *   npx tsx scripts/verify/verify-attachment-guard.ts
 */
import { NOTICE_MARKER, findRiskyLinks, guardVerdict, noticeFor, redactLinks, runGuard } from "../../.github/scripts/attachment_guard.mjs";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failed++;
}

const SPAM_URL = "https://github.com/user-attachments/files/23456789/inteluhdlag.zip";
const SPAM_BODY = `[inteluhdlag.zip](${SPAM_URL})\nI'd start by running the attached diagnostic utility, then drop pixel ratio to 1.0 and graphics to Medium; 16 fps at RISE with Intel UHD 620 looks GPU-bound. Updating the Intel driver and closing background tabs should also help.`;

// --- Link rules ---
const spam = guardVerdict({ body: SPAM_BODY, authorAssociation: "NONE", userType: "User" });
check("#278 spam reply (attached zip) is removed", spam.action === "remove" && spam.links[0]?.name === "inteluhdlag.zip", JSON.stringify(spam));

const oldStyle = findRiskyLinks("logs: https://github.com/someone/repo/files/1234/fix.rar");
check("Repo-scoped attachment (owner/repo/files/...) counts", oldStyle.length === 1 && oldStyle[0].kind === "archive");

const storage = findRiskyLinks("https://github-production-user-asset-6210df.s3.amazonaws.com/1/2/patch.7z?X-Amz-Signature=abc");
check("Attachment storage host counts", storage.length === 1 && storage[0].name === "patch.7z");

const program = findRiskyLinks("get it here https://example.net/dl/FpsBooster.exe?ref=gh.");
check("Program on any site counts, trailing punctuation trimmed", program.length === 1 && program[0].kind === "program" && program[0].url.endsWith("?ref=gh"), JSON.stringify(program));

const doubleExt = findRiskyLinks("https://files.example.org/report.pdf.scr");
check("Double extension ending in .scr counts", doubleExt.length === 1);

const encoded = findRiskyLinks("https://github.com/user-attachments/files/9/Intel%20UHD%20fix.zip");
check("Encoded file name is decoded", encoded[0]?.name === "Intel UHD fix.zip", encoded[0]?.name);

const modLink = findRiskyLinks("Model link: https://www.racedepartment.com/downloads/spa.123/download and https://example.com/mods/spa_2022.7z");
check("Archive on another site (mod request) is left alone", modLink.length === 0, JSON.stringify(modLink));

const ownRelease = findRiskyLinks("https://github.com/librecorsa/librecorsa/releases/download/desktop-v0.2.3/LibreCorsa-Setup.exe and https://librecorsa.org/download/LibreCorsa.apk");
check("Own releases and own site are exempt", ownRelease.length === 0, JSON.stringify(ownRelease));

const ownRepoAttachment = findRiskyLinks("https://github.com/librecorsa/librecorsa/files/555/fix.zip");
check("An attachment uploaded under our own repo still counts", ownRepoAttachment.length === 1);

const harmless = findRiskyLinks(
  "![shot](https://github.com/user-attachments/assets/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab) https://github.com/user-attachments/files/7/console.txt https://github.com/librecorsa/librecorsa/blob/main/src/app.js",
);
check("Screenshots, text logs and source links are fine", harmless.length === 0, JSON.stringify(harmless));

const dup = findRiskyLinks(`${SPAM_URL} again ${SPAM_URL}`);
check("Repeated link is listed once", dup.length === 1);

// --- Who is checked ---
for (const assoc of ["OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR"]) {
  const v = guardVerdict({ body: SPAM_BODY, authorAssociation: assoc, userType: "User" });
  check(`${assoc} is exempt`, v.action === "ok" && v.reason === "trusted");
}
check("FIRST_TIME_CONTRIBUTOR is checked", guardVerdict({ body: SPAM_BODY, authorAssociation: "FIRST_TIME_CONTRIBUTOR" }).action === "remove");
check("Bots are exempt", guardVerdict({ body: SPAM_BODY, authorAssociation: "NONE", userType: "Bot" }).action === "ok");
check("Empty body is fine", guardVerdict({ body: null, authorAssociation: "NONE" }).action === "ok");

// --- Redaction ---
const issueBody = `Crash log attached\n\n[crash.zip](${SPAM_URL})\n\n<a href="https://example.net/x.exe">tool</a>\n\nmirror: <https://example.net/x.exe>\n\nraw https://example.net/x.exe end`;
const issueLinks = findRiskyLinks(issueBody);
const redacted = redactLinks(issueBody, issueLinks);
check("Redaction removes every risky URL", !redacted.includes("user-attachments") && !redacted.includes("x.exe"), JSON.stringify(redacted));
check("Redaction keeps the text and link labels", redacted.includes("Crash log attached") && redacted.includes("crash.zip (file removed)") && redacted.includes("tool (file removed)"), JSON.stringify(redacted));

const notice = noticeFor({ links: spam.links, login: "2branchsam9", where: "comment" });
check("Notice names the file and does not ping the account", notice.includes("`inteluhdlag.zip`") && notice.includes("`2branchsam9`") && !notice.includes("@2branchsam9"));
const crafted = findRiskyLinks("https://evil.example/dl/%0A%0A%5Bofficial%20fix%5D%28https%3A%2F%2Fevil.example%29%20%40KhazP%0A%0Ax.exe");
const craftedNotice = noticeFor({ links: crafted, login: "spam", where: "comment" });
const craftedLine = craftedNotice.split("\n").find((l) => l.startsWith("A comment")) ?? "";
check(
  "Crafted file name can't break out of the notice (no newline, link or mention)",
  crafted.length === 1 && !craftedLine.includes("](") && !craftedLine.includes("@") && craftedNotice.split("\n").length === noticeFor({ links: spam.links, where: "comment" }).split("\n").length,
  JSON.stringify(craftedLine),
);
check("Notice carries the dedupe marker", notice.startsWith(NOTICE_MARKER));

// --- Event handling against a fake GitHub client ---
type Call = [string, Record<string, unknown>];
function fakeClient(opts: { deleteStatus?: number; existing?: { body: string; user: { type: string } }[] } = {}) {
  const calls: Call[] = [];
  const github = {
    paginate: async (fn: (a: Record<string, unknown>) => Promise<unknown>, a: Record<string, unknown>) => {
      await fn(a);
      return opts.existing ?? [];
    },
    rest: {
      issues: {
        deleteComment: async (a: Record<string, unknown>) => {
          calls.push(["deleteComment", a]);
          if (opts.deleteStatus) throw Object.assign(new Error(opts.deleteStatus === 404 ? "Not Found" : "Resource not accessible by integration"), { status: opts.deleteStatus });
        },
        createComment: async (a: Record<string, unknown>) => void calls.push(["createComment", a]),
        update: async (a: Record<string, unknown>) => void calls.push(["update", a]),
        listComments: async (a: Record<string, unknown>) => void calls.push(["listComments", a]),
      },
    },
    graphql: async (query: string, vars: Record<string, unknown>) => {
      const op = /\{\s*(\w+)\(/.exec(query)?.[1] ?? "?";
      calls.push([op, vars]);
      return {};
    },
  };
  const core = { info: () => {} };
  return { github, core, calls };
}
const repo = { owner: "librecorsa", repo: "librecorsa" };
const spamComment = { id: 42, node_id: "DC_42", body: SPAM_BODY, author_association: "NONE", user: { login: "2branchsam9", type: "User" } };

// tsx runs suites as CommonJS, so the event checks run inside an async function
async function eventChecks(): Promise<void> {
  {
    const { github, core, calls } = fakeClient();
    await runGuard({ github, core, context: { eventName: "issue_comment", repo, payload: { action: "created", comment: spamComment, issue: { number: 278 } } } });
    check(
      "issue_comment: deletes the comment, then posts a notice on the issue",
      calls.map((c) => c[0]).join() === "deleteComment,listComments,createComment" && calls[0][1].comment_id === 42 && calls[2][1].issue_number === 278,
      JSON.stringify(calls.map((c) => c[0])),
    );
  }
  {
    const { github, core, calls } = fakeClient({ deleteStatus: 404 });
    await runGuard({ github, core, context: { eventName: "issue_comment", repo, payload: { action: "created", comment: spamComment, issue: { number: 278 } } } });
    check("issue_comment already deleted by hand: notice still posted", calls.map((c) => c[0]).join() === "deleteComment,listComments,createComment");
  }
  {
    const { github, core, calls } = fakeClient({ existing: [{ body: `${NOTICE_MARKER}\nA comment was removed`, user: { type: "Bot" } }] });
    await runGuard({ github, core, context: { eventName: "issue_comment", repo, payload: { action: "created", comment: spamComment, issue: { number: 278 } } } });
    check("Second spam comment the same day: deleted, no second notice", calls.map((c) => c[0]).join() === "deleteComment,listComments", JSON.stringify(calls.map((c) => c[0])));
  }
  {
    const { github, core, calls } = fakeClient({ existing: [{ body: `${NOTICE_MARKER} quoted by a person`, user: { type: "User" } }] });
    await runGuard({ github, core, context: { eventName: "issue_comment", repo, payload: { action: "created", comment: spamComment, issue: { number: 278 } } } });
    check("A person quoting the marker doesn't suppress the notice", calls.map((c) => c[0]).join() === "deleteComment,listComments,createComment");
  }
  {
    const { github, core, calls } = fakeClient({ deleteStatus: 403 });
    let threw = false;
    try {
      await runGuard({ github, core, context: { eventName: "issue_comment", repo, payload: { action: "created", comment: spamComment, issue: { number: 278 } } } });
    } catch {
      threw = true;
    }
    check("issue_comment delete refused: run fails instead of posting", threw && calls.length === 1);
  }
  {
    const { github, core, calls } = fakeClient();
    await runGuard({
      github,
      core,
      context: { eventName: "issue_comment", repo, payload: { action: "created", comment: { ...spamComment, author_association: "OWNER" }, issue: { number: 278 } } },
    });
    check("issue_comment from the owner: no calls", calls.length === 0);
  }
  {
    const { github, core, calls } = fakeClient();
    await runGuard({
      github,
      core,
      context: { eventName: "issues", repo, payload: { action: "opened", issue: { number: 300, body: issueBody, author_association: "NONE", user: { login: "x", type: "User" } } } },
    });
    check(
      "issues: body redacted in place, then a notice",
      calls.map((c) => c[0]).join() === "update,listComments,createComment" && !String(calls[0][1].body).includes("x.exe") && calls[0][1].issue_number === 300,
    );
  }
  {
    const { github, core, calls } = fakeClient();
    await runGuard({
      github,
      core,
      context: { eventName: "discussion_comment", repo, payload: { action: "created", comment: spamComment, discussion: { node_id: "D_1" } } },
    });
    check(
      "discussion_comment: deleted by node id, notice on the discussion",
      calls.map((c) => c[0]).join() === "deleteDiscussionComment,addDiscussionComment" && calls[0][1].id === "DC_42" && calls[1][1].discussionId === "D_1",
      JSON.stringify(calls),
    );
  }
  {
    const { github, core, calls } = fakeClient();
    await runGuard({
      github,
      core,
      context: { eventName: "discussion", repo, payload: { action: "created", discussion: { node_id: "D_2", body: SPAM_BODY, author_association: "NONE", user: { login: "y", type: "User" } } } },
    });
    check(
      "discussion: body redacted, then a notice",
      calls.map((c) => c[0]).join() === "updateDiscussion,addDiscussionComment" && !String(calls[0][1].body).includes("user-attachments"),
      JSON.stringify(calls),
    );
  }
  {
    const { github, core, calls } = fakeClient();
    await runGuard({
      github,
      core,
      context: { eventName: "issue_comment", repo, payload: { action: "created", comment: { ...spamComment, body: "Same here on a UHD 620, 18 fps." }, issue: { number: 278 } } },
    });
    check("Ordinary reply: no calls", calls.length === 0);
  }
}

void eventChecks().then(() => {
  console.log(failed ? `\n${failed} attachment guard check(s) failed.` : "\nAll attachment guard checks passed.");
  if (failed) process.exit(1);
});
