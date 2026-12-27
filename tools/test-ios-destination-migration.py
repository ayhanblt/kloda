#!/usr/bin/env python3
"""Disposable host checks for the ADR0027 backup_destination kind migration; production SQLite code, no device."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parent.parent
native = repo / "apps/mobile/modules/native/ios"
with tempfile.TemporaryDirectory(prefix="kloda-destination-") as scratch:
    root = Path(scratch)
    # Same isolation as tools/test-ios-webdav-journal.py: real journal, unrelated PC table initializers stubbed.
    stub = root / "UnrelatedJournalTables.swift"
    re_mod = __import__("re")
    encode = re_mod.search(r"  static func encode\(_ data: Data\) -> String \{\n.*?\n  \}\n", (native / "IosWebDavClient.swift").read_text(), re_mod.S).group(0)
    kinds = re_mod.search(r"  static let oauthKinds: Set<String> = \[[^\]]*\]\n", (native / "IosCloudTarget.swift").read_text()).group(0)
    stub.write_text("import Foundation\nenum IosPairingFailure: Error { case native(String) }\nenum IosWebDavClient {\n" + encode + "}\nenum IosCloudTarget {\n" + kinds + "}\nextension IosSyncJournal {\n" + "\n".join(
        f"  func {name}() throws {{}}" for name in [
            "createFilesJobs", "createCompletedRevisionCache", "createFilesRuns", "createPhotos",
            "createAutomatic", "createAutomaticPlan"]
    ) + "\n}\n")
    binary = root / "ios-destination-checks"
    sync_engine_lib = repo / "target/debug/libkloda_sync_engine.a"
    subprocess.run(["rustup", "run", "1.99.0", "cargo", "rustc", "--locked",
        "--manifest-path", str(repo / "Cargo.toml"), "-p", "kloda_sync_engine",
        "--lib", "--crate-type", "staticlib"], check=True, cwd=repo)
    sources = [native / name for name in ["IosSyncJournal.swift", "IosSyncEngineClient.swift", "IosWebDavProfile.swift",
        "IosWebDavJournal.swift", "IosWebDavPublication.swift",
        "IosPhotoJson.swift", "IosPhotoManifest.swift", "IosWebDavPhotoManifest.swift",
        "IosWebDavRuns.swift", "IosWebDavSchedule.swift", "IosWebDavPublicationPath.swift", "IosWebDavReviewAuthorization.swift", "IosFilesRestoreJournal.swift", "IosLocalRestorePublication.swift", "IosWebDavRestoreJournal.swift", "IosAutomaticPolicy.swift",
        "IosRecoveryCode.swift", "IosRecoveryCatalog.swift", "IosRecoveryCatalogJournal.swift", "IosRecoveryImportJournal.swift"]]
    # Swift 5 like test-ios-webdav-journal.py; the existing IosWebDavPublication.swift is not Swift 6 clean.
    subprocess.run(["xcrun", "swiftc", "-swift-version", "5", *map(str, sources), str(stub),
        str(repo / "packages/pairing-native/apple/tests/IosDestinationMigrationChecks.swift"),
        str(sync_engine_lib),
        "-o", str(binary)], check=True, cwd=repo)
    subprocess.run([str(binary), str(root)], check=True, timeout=20)
