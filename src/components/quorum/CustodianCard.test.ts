import { describe, expect, it } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { StagedPinKeyFile } from "../../lib/keyfileRouting";
import { CustodianCard } from "./CustodianCard";
import { CustodianGrid, type CustodianState } from "./CustodianGrid";

describe("CustodianCard PIN staging and cancel controls", () => {
  it("renders the amber PIN prompt with filename, Unlock, and Cancel for a staged .dkey file", () => {
    const staged: StagedPinKeyFile = {
      fileName: "bob_p2.dkey",
      filePath: "/keys/bob_p2.dkey",
      isPqc: false,
      custodianId: 2,
    };

    const html = renderToStaticMarkup(
      React.createElement(CustodianCard, {
        custodianId: 2,
        label: "Bob",
        authType: "keyfile",
        isVerified: false,
        mode: "decrypt_unlock",
        stagedPinKeyFile: staged,
        onClearStagedPinKeyFile: () => {},
        onCredentialSubmit: () => {},
      }),
    );

    expect(html).toContain('data-testid="custodian-pin-prompt-2"');
    expect(html).toContain("PIN-Protected Key File: bob_p2.dkey");
    expect(html).toContain('placeholder="Enter Key Share PIN..."');
    expect(html).toContain(">Unlock<");
    expect(html).toContain(">Cancel<");
    expect(html).not.toContain("Select .dkey Share File");
  });

  it("renders the amber PIN prompt with filename, Unlock, and Cancel for a staged .pqc file", () => {
    const staged: StagedPinKeyFile = {
      fileName: "carol_p3.pqc",
      filePath: "/keys/carol_p3.pqc",
      isPqc: true,
      custodianId: 3,
    };

    const html = renderToStaticMarkup(
      React.createElement(CustodianCard, {
        custodianId: 3,
        label: "Carol",
        authType: "postquantum",
        isVerified: false,
        mode: "decrypt_unlock",
        stagedPinKeyFile: staged,
        onClearStagedPinKeyFile: () => {},
        onCredentialSubmit: () => {},
      }),
    );

    expect(html).toContain('data-testid="custodian-pqc-pin-prompt-3"');
    expect(html).toContain("PIN-Protected Post-Quantum Key: carol_p3.pqc");
    expect(html).toContain('placeholder="Enter Key PIN..."');
    expect(html).toContain(">Unlock<");
    expect(html).toContain(">Cancel<");
    expect(html).not.toContain("Select .pqc Key File");
  });

  it("renders file picker buttons when no PIN keyfile is staged", () => {
    const dkeyHtml = renderToStaticMarkup(
      React.createElement(CustodianCard, {
        custodianId: 2,
        label: "Bob",
        authType: "keyfile",
        isVerified: false,
        mode: "decrypt_unlock",
        onCredentialSubmit: () => {},
      }),
    );
    expect(dkeyHtml).toContain("Select .dkey Share File");
    expect(dkeyHtml).not.toContain('data-testid="custodian-pin-prompt-2"');

    const pqcHtml = renderToStaticMarkup(
      React.createElement(CustodianCard, {
        custodianId: 3,
        label: "Carol",
        authType: "pqc",
        isVerified: false,
        mode: "decrypt_unlock",
        onCredentialSubmit: () => {},
      }),
    );
    expect(pqcHtml).toContain("Select .pqc Key File");
    expect(pqcHtml).not.toContain('data-testid="custodian-pqc-pin-prompt-3"');
  });

  it("forwards stagedPinKeyFile through CustodianGrid to only the matched custodian card", () => {
    const custodians: CustodianState[] = [
      {
        custodianId: 1,
        label: "Alice",
        authType: "keyfile",
        isVerified: true,
        shareDataJson: JSON.stringify({ id: 1, data: [1, 2, 3] }),
      },
      {
        custodianId: 2,
        label: "Bob",
        authType: "keyfile",
        isVerified: false,
        stagedPinKeyFile: {
          fileName: "bob_p2.dkey",
          filePath: "/keys/bob_p2.dkey",
          isPqc: false,
          custodianId: 2,
        },
      },
      {
        custodianId: 3,
        label: "Carol",
        authType: "postquantum",
        isVerified: false,
      },
    ];

    const html = renderToStaticMarkup(
      React.createElement(CustodianGrid, {
        custodians,
        mode: "decrypt_unlock",
        onCredentialSubmit: () => {},
        onClearStagedPinKeyFile: () => {},
      }),
    );

    expect(html).toContain("VERIFIED");
    expect(html).toContain('data-testid="custodian-pin-prompt-2"');
    expect(html).toContain("PIN-Protected Key File: bob_p2.dkey");
    expect(html).toContain("Select .pqc Key File");
    expect(html).not.toContain('data-testid="custodian-pqc-pin-prompt-3"');
  });
});
