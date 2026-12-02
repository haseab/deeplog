# Pendant transfer concurrency checks

Run the custody suite from `ios/PendantCollector` with `swift test --jobs 2`.
The opt-in disk comparison is:

```sh
PENDANT_TRANSFER_BENCHMARK=1 swift test --jobs 2 --filter TransferLoadTests
```

Each trial seeds 4,000 invented uploaded bundle records and 1,000 retained raw
pages, then durably saves and packages 384 new synthetic pages. Queue inspection
runs every 16 arrivals. Trials alternate policy order, compare batch thresholds
8/32/96 and queue widths 1/16, and verify every new raw byte, the complete pending
bundle coverage and the restarted contiguous saved boundary. No device, network,
provider request, or transcription runs in this comparison. A handoff timing is
observed at the end of its task group, not the exact start of a network upload.

Three trials per policy produced these development-host medians:

| Batch threshold | Queue width | Pages/s | p95 handling ms | First observed handoff s |
| --- | --- | --- | --- | --- |
| 8 | 1 | 180 | 23 | 0.113 |
| 8 | 16 | 163 | 113 | 0.116 |
| 32 | 1 | 286 | 19 | 0.253 |
| 32 | 16 | 255 | 70 | 0.191 |
| 96 | 1 | 268 | 23 | 0.383 |
| 96 | 16 | 173 | 87 | 0.463 |

All 18 trials verified their 384 new pages. These are bounded synthetic disk
measurements, not Bluetooth or iPhone throughput claims. The samples do not
establish a universal winning threshold. Larger actor queues increased tail
latency without a demonstrated throughput benefit. Smaller batches reduced
first handoff delay while creating more upload files. Retain the current
adaptive thresholds until a controlled device/network comparison supports a
change; do not infer network concurrency from this disk test.

The regular suite additionally exercises 12 fragment configurations (96/244/512/
1,024 payload bytes and 1/4/16 interleaved messages), reversed fragment arrival,
duplicate partial fragments, and eight concurrent page-save/upload-confirmation
lanes. Exact page bytes and restart custody are checked; uploading does not
authorize release beyond a verified transcript prefix.

The referenced reverse-engineered protocol exposes batch and real-time flags
in `DownloadFlashPages`, with no page-range request field. This is evidence about
the documented command, not proof of all firmware capabilities. Keep the proven
batch path and verify any additional transport against retained-page custody
before enabling it. References: [protocol definitions](https://github.com/sdelcore/pendant-cli/blob/main/proto/pendant.proto)
and [protocol notes](https://github.com/sdelcore/pendant-cli/blob/main/PROTOCOL.md).

Physical validation should record application build, connection stability,
received/new/duplicate pages, save service and queue latency, handoff counts,
successful upload receipts, and contiguous custody checkpoints. Separate
producer-limited live recording from saturated backlog replay. Preserve data
and avoid manufacturing a backlog on an active user's collector merely to claim
a radio limit. A full Xcode XCTest toolchain is required for these Swift tests;
command-line Swift alone may not provide XCTest.
