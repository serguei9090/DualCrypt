import { describe, expect, it } from "bun:test";
import {
  hasKeyfileCustodians,
  isKeyfilePath,
  type RoutableCustodian,
  resolveBulkKeyfileRoute,
  validateKeyfileForCustodian,
  validateShareIdMatchesSlot,
} from "./keyfileRouting";
import type { KeyFileParseResult } from "./tauri";

const makeCustodians = (): RoutableCustodian[] => [
  { custodianId: 1, label: "Alice", authType: "keyfile", isVerified: false },
  { custodianId: 2, label: "Bob", authType: "postquantum", isVerified: false },
  { custodianId: 3, label: "Carol", authType: "passphrase", isVerified: false },
  {
    custodianId: 4,
    label: "Escrow Vault",
    authType: "keyfile",
    isVerified: false,
    timelockNotBeforeUtc: 2_000_000_000,
  },
];

describe("isKeyfilePath", () => {
  it("matches .dkey, .pqc, .key, and .json case-insensitively", () => {
    expect(isKeyfilePath("custodian_1_alice.dkey")).toBe(true);
    expect(isKeyfilePath("/tmp/CUSTODIAN_2.PQC")).toBe(true);
    expect(isKeyfilePath("C:\\keys\\share.key")).toBe(true);
    expect(isKeyfilePath("share.JSON")).toBe(true);
  });

  it("rejects .denc, .pqc.pub, and unrelated file extensions", () => {
    expect(isKeyfilePath("archive.denc")).toBe(false);
    expect(isKeyfilePath("custodian_2_bob.pqc.pub")).toBe(false);
    expect(isKeyfilePath("notes.txt")).toBe(false);
    expect(isKeyfilePath("")).toBe(false);
  });
});

describe("hasKeyfileCustodians", () => {
  it("returns false when only passphrase and yubikey custodians exist", () => {
    expect(hasKeyfileCustodians([{ authType: "passphrase" }, { authType: "yubikey" }])).toBe(false);
  });

  it("returns true when any custodian uses keyfile, pqc, or postquantum", () => {
    expect(hasKeyfileCustodians([{ authType: "passphrase" }, { authType: "keyfile" }])).toBe(true);
    expect(hasKeyfileCustodians([{ authType: "passphrase" }, { authType: "pqc" }])).toBe(true);
    expect(hasKeyfileCustodians([{ authType: "yubikey" }, { authType: "postquantum" }])).toBe(true);
  });
});

describe("validateKeyfileForCustodian", () => {
  it("verifies a matching plaintext .dkey share", () => {
    const target = makeCustodians()[0];
    const parsed: KeyFileParseResult = {
      custodian_id: 1,
      share: { id: 1, data: [1, 2, 3] },
      is_pin_protected: false,
      is_pqc: false,
    };
    const res = validateKeyfileForCustodian(parsed, target, "alice.dkey", 1_700_000_000);
    expect(res.status).toBe("verified");
    if (res.status === "verified") {
      expect(res.custodianId).toBe(1);
      expect(res.authType).toBe("keyfile");
      expect(res.keyFileContent).toBe(JSON.stringify({ id: 1, data: [1, 2, 3] }));
    }
  });

  it("rejects when custodian_id does not match target card", () => {
    const target = {
      custodianId: 2,
      label: "Custodian 2",
      authType: "keyfile" as const,
      isVerified: false,
    };
    const parsed: KeyFileParseResult = {
      custodian_id: 1,
      share: { id: 1, data: [9, 8, 7] },
      is_pin_protected: false,
      is_pqc: false,
    };
    const res = validateKeyfileForCustodian(parsed, target, "custodian_1.dkey", 1_700_000_000);
    expect(res.status).toBe("rejected");
    if (res.status === "rejected") {
      expect(res.reason).toContain("Custodian 1 (P1)");
      expect(res.reason).toContain("Custodian 2 (P2)");
    }
  });

  it("rejects authType mismatch (.pqc dropped on .dkey card and vice versa)", () => {
    const keyfileTarget = makeCustodians()[0];
    const pqcParsed: KeyFileParseResult = {
      custodian_id: 1,
      share: null,
      pqc_private_key_base64: "AAAA",
      is_pin_protected: false,
      is_pqc: true,
    };
    const res1 = validateKeyfileForCustodian(pqcParsed, keyfileTarget, "alice.pqc", 1_700_000_000);
    expect(res1.status).toBe("rejected");

    const pqcTarget = makeCustodians()[1];
    const dkeyParsed: KeyFileParseResult = {
      custodian_id: 2,
      share: { id: 2, data: [4, 5] },
      is_pin_protected: false,
      is_pqc: false,
    };
    const res2 = validateKeyfileForCustodian(dkeyParsed, pqcTarget, "bob.dkey", 1_700_000_000);
    expect(res2.status).toBe("rejected");
  });

  it("rejects keyfiles targeting a time-locked custodian", () => {
    const timelocked = makeCustodians()[3];
    const parsed: KeyFileParseResult = {
      custodian_id: 4,
      share: { id: 4, data: [7, 7, 7] },
      is_pin_protected: false,
      is_pqc: false,
    };
    const res = validateKeyfileForCustodian(parsed, timelocked, "escrow.dkey", 1_700_000_000);
    expect(res.status).toBe("rejected");
    if (res.status === "rejected") {
      expect(res.reason).toContain("time-locked");
    }
  });

  it("accepts a keyfile once timelock release timestamp has passed", () => {
    const timelocked = makeCustodians()[3];
    const parsed: KeyFileParseResult = {
      custodian_id: 4,
      share: { id: 4, data: [7, 7, 7] },
      is_pin_protected: false,
      is_pqc: false,
    };
    const res = validateKeyfileForCustodian(parsed, timelocked, "escrow.dkey", 2_000_000_001);
    expect(res.status).toBe("verified");
  });

  it("stages PIN-protected keyfiles when custodian and authType match", () => {
    const pqcTarget = makeCustodians()[1];
    const parsed: KeyFileParseResult = {
      custodian_id: 2,
      share: null,
      is_pin_protected: true,
      is_pqc: true,
    };
    const res = validateKeyfileForCustodian(parsed, pqcTarget, "bob_pin.pqc", 1_700_000_000);
    expect(res).toEqual({
      status: "pin_required",
      custodianId: 2,
      isPqc: true,
    });
  });
});

describe("resolveBulkKeyfileRoute", () => {
  it("routes valid plaintext .dkey and .pqc files to exact matching slots", () => {
    const custodians = makeCustodians();
    const verifiedIds = new Set<number>();

    const dkeyRoute = resolveBulkKeyfileRoute(
      { custodian_id: 1, share: { id: 1, data: [1, 2] }, is_pin_protected: false, is_pqc: false },
      custodians,
      "alice.dkey",
      verifiedIds,
      1_700_000_000,
    );
    expect(dkeyRoute.status).toBe("verified");
    if (dkeyRoute.status === "verified") {
      expect(dkeyRoute.custodian.custodianId).toBe(1);
      verifiedIds.add(1);
    }

    const pqcRoute = resolveBulkKeyfileRoute(
      {
        custodian_id: 2,
        share: null,
        pqc_private_key_base64: "cHFjLXByaXY=",
        is_pin_protected: false,
        is_pqc: true,
      },
      custodians,
      "bob.pqc",
      verifiedIds,
      1_700_000_000,
    );
    expect(pqcRoute.status).toBe("verified");
    if (pqcRoute.status === "verified") {
      expect(pqcRoute.custodian.custodianId).toBe(2);
      expect(pqcRoute.authType).toBe("pqc");
    }
  });

  it("rejects duplicate keyfile for an already verified slot", () => {
    const custodians = makeCustodians();
    const verifiedIds = new Set<number>([1]);
    const route = resolveBulkKeyfileRoute(
      { custodian_id: 1, share: { id: 1, data: [1, 2] }, is_pin_protected: false, is_pqc: false },
      custodians,
      "alice_dup.dkey",
      verifiedIds,
      1_700_000_000,
    );
    expect(route.status).toBe("rejected");
    if (route.status === "rejected") {
      expect(route.reason).toContain("already verified");
    }
  });

  it("rejects keyfile whose custodian_id does not exist in container", () => {
    const route = resolveBulkKeyfileRoute(
      { custodian_id: 9, share: { id: 9, data: [9] }, is_pin_protected: false, is_pqc: false },
      makeCustodians(),
      "other.dkey",
      new Set(),
      1_700_000_000,
    );
    expect(route.status).toBe("rejected");
    if (route.status === "rejected") {
      expect(route.reason).toContain("Custodian 9 (P9)");
    }
  });

  it("rejects keyfile targeting a passphrase custodian slot", () => {
    const route = resolveBulkKeyfileRoute(
      { custodian_id: 3, share: { id: 3, data: [3] }, is_pin_protected: false, is_pqc: false },
      makeCustodians(),
      "carol.dkey",
      new Set(),
      1_700_000_000,
    );
    expect(route.status).toBe("rejected");
    if (route.status === "rejected") {
      expect(route.reason).toContain("passphrase");
    }
  });
});

describe("validateShareIdMatchesSlot", () => {
  it("allows matching share IDs and non-keyfile submissions", () => {
    expect(validateShareIdMatchesSlot(1)).toBe(true);
    expect(validateShareIdMatchesSlot(2, JSON.stringify({ id: 2, data: [1] }), 2)).toBe(true);
  });

  it("rejects mismatched share.id or mismatched parsedCustodianId", () => {
    expect(validateShareIdMatchesSlot(2, JSON.stringify({ id: 1, data: [1] }))).toBe(false);
    expect(validateShareIdMatchesSlot(2, undefined, 1)).toBe(false);
    expect(validateShareIdMatchesSlot(2, "not-valid-json")).toBe(false);
  });
});
