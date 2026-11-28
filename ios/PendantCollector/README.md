# Pendant Collector

A minimal native iPhone collector for the archive server. Requires iOS 17 or newer, Xcode and XcodeGen.

Generate the project and test the durable queue:

    swift test
    xcodegen generate

Open PendantCollector.xcodeproj and use a valid Apple development signing identity and provisioning profile for your phone. A private Local.xcconfig can configure Debug signing and COLLECTOR_SERVER_HOST. It is ignored by Git. The Release configuration does not include private development overrides.

The server URL is entered in the app, or supplied through the private Debug configuration. Enter the approved owner email and request a magic link yourself. Open the email on the same phone and use Open Pendant to finish PKCE sign-in.

Start collection only after the server, private bucket, queue migrations and transcription worker are configured. Allow Bluetooth access. Leave the existing system pairing intact; no reset or encryption-key provisioning is part of this app.

The current build needs real-device background, offline, restart and failure-recovery validation before it can be treated as an unattended replacement. See docs/pendant-collection.md in the repository root for the custody model and cutover checklist.
