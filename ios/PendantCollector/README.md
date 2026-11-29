# Pendant for DeepLog

A native iPhone timeline, transcript reader and background Pendant collector. Requires iOS 17 or newer. AccessorySetupKit recovery requires iOS 18 or newer.

Generate and build with XcodeGen and an Apple signing profile:

    swift test
    xcodegen generate

Private Debug settings belong in ignored Local.xcconfig. Release builds exclude those overrides. Configure the archive's HTTPS host and use the approved owner's magic link. Tokens stay in Keychain.

In the Pendant tab, choose Enable background recovery and authorize the existing accessory. Migration preserves its Bluetooth bond and recordings. Start syncing and leave Bluetooth enabled. The app uses Bluetooth restoration, event-driven durable writes and file-backed background uploads. Mobile data is enabled by default and can be disabled in the app.

The timeline uses the same archive records and transcript APIs as the web reader. Adjacent capture records are grouped for reading. Recent days and opened transcripts are cached locally with file protection. Sync status uses measured audio duration and observed transfer rate; unreceived audio is not assigned an invented duration.

Configure the private bucket, migrations and deployed transcription worker before cutover. See docs/pendant-collection.md for custody, runtime settings and real-device validation. A build is not proof of locked-screen, cellular or long-disconnection behavior.
