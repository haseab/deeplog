import SwiftUI

struct PendantActivityView:View {
    let model:CollectorModel
    var body:some View {
        DeepCard {
            VStack(alignment:.leading,spacing:16) {
                AudioReceptionStatus(model:model)
                Rectangle().fill(DeepTheme.line).frame(height:1)
                if let activity=model.serverProgress?.activity {
                    HStack(alignment:.firstTextBaseline) {
                        VStack(alignment:.leading,spacing:5) {
                            Text(activity.processedSeconds==0 && activity.unmeasuredRecordings>0 ? "Measuring":AudioTime.text(activity.processedSeconds))
                                .font(.largeTitle.weight(.bold)).monospacedDigit()
                            Text("Audio processed · all time").font(.caption).foregroundStyle(DeepTheme.muted)
                        }
                        Spacer(minLength:8)
                        ServerProcessingIndicator(model:model)
                    }
                    ActivityHistory(activity:activity)
                    if activity.unmeasuredRecordings>0 {
                        Text("Earlier audio is still being measured. This total includes confirmed durations.").font(.caption).foregroundStyle(DeepTheme.muted)
                    }
                }else{
                    HStack(spacing:10) {
                        ProgressView().controlSize(.small)
                        Text("Checking confirmed audio time…").font(.subheadline).foregroundStyle(DeepTheme.muted)
                    }
                }
            }
        }
    }
}
private struct AudioReceptionStatus:View {
    let model:CollectorModel
    var body:some View {
        SwiftUI.TimelineView(.periodic(from:.now,by:2)) { context in
            let replaying=model.enabled && model.isConnected && !CollectionFeedback.stale(model.transferActivity.lastReceivedAt,now:context.date,after:10) && CollectionFeedback.stale(model.transferActivity.lastSavedAt,now:context.date,after:10)
            let receiving=model.enabled && model.isConnected && AudioTime.isReceiving(last:model.lastAudioReceived,now:context.date)
            HStack(spacing:9) {
                Circle().fill(receiving || replaying ? DeepTheme.success:DeepTheme.muted.opacity(0.4)).frame(width:8,height:8).accessibilityHidden(true)
                VStack(alignment:.leading,spacing:3) {
                    Text(replaying ? "Replaying saved pages":receiving ? "Receiving audio":model.enabled ? (model.isConnected ? "Connected · no recent audio saved":"Waiting for Bluetooth"):"Collection paused")
                        .font(.subheadline.weight(.medium))
                    if let last=model.lastAudioReceived {
                        HStack(spacing:3) {Text("New audio last saved on phone");Text(last,style:.relative);Text("ago")}
                            .font(.caption).foregroundStyle(DeepTheme.muted)
                    }else{Text("Receipt time is not the time the audio was recorded. Recording continuity is unverified.").font(.caption).foregroundStyle(DeepTheme.muted)}
                }
                Spacer(minLength:0)
            }
        }
    }
}
private struct ActivityHistory:View {
    let activity:ConfirmedActivity
    @State private var selectedID:String?
    private var selected:ActivityBucket? {activity.buckets.first{$0.id==selectedID}}
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            HStack {
                Text("Past 60 minutes").font(.caption.weight(.medium)).foregroundStyle(DeepTheme.muted)
                Spacer()
                Text(AudioTime.text(activity.processedLastHourSeconds)).font(.subheadline).monospacedDigit()
            }
            chart.frame(height:96).padding(.vertical,8)
            Group {
                if let selected {
                    HStack {
                        Text(ArchiveDate.parse(selected.at) ?? .distantPast,format:.dateTime.hour().minute())
                        Spacer()
                        Text("\(AudioTime.text(selected.processedSeconds)) processed")
                    }.font(.caption).monospacedDigit()
                }else{ActivityWindowFooter(sampledAt:ArchiveDate.parse(activity.sampledAt))}
            }.frame(height:18)
            Text("Each bar shows when processing finished, not when audio was recorded. Retries count once.").font(.caption).foregroundStyle(DeepTheme.muted)
        }
    }
    private var chart:some View {
        Canvas { context,size in
            let buckets=activity.buckets
            guard !buckets.isEmpty else{return}
            let peak=max(1,buckets.map(\.processedSeconds).max() ?? 0),step=size.width/Double(buckets.count)
            for (index,bucket) in buckets.enumerated() {
                let height=bucket.processedSeconds>0 ? max(3,(size.height-8)*bucket.processedSeconds/peak):1
                let rect=CGRect(x:Double(index)*step,y:size.height-height,width:max(1,step-2),height:height)
                context.fill(Path(roundedRect:rect,cornerRadius:1.5),with:.color(bucket.id==selectedID ? DeepTheme.text:DeepTheme.accent.opacity(bucket.processedSeconds>0 ? 0.9:0.12)))
            }
        }
        .contentShape(Rectangle())
        .overlay {
            GeometryReader { geometry in
                Color.clear.contentShape(Rectangle())
                    .onTapGesture(coordinateSpace:.local){point in select(at:point.x,width:geometry.size.width)}
                    .simultaneousGesture(DragGesture(minimumDistance:12).onChanged{gesture in
                        guard abs(gesture.translation.width)>abs(gesture.translation.height)*1.2 else{return}
                        select(at:gesture.location.x,width:geometry.size.width)
                    })
            }
        }
        .accessibilityElement(children:.ignore)
        .accessibilityLabel("Audio processed during the past hour")
        .accessibilityValue(selected.map{AudioTime.text($0.processedSeconds)+" at "+(ArchiveDate.parse($0.at)?.formatted(date:.omitted,time:.shortened) ?? "")} ?? AudioTime.text(activity.processedLastHourSeconds))
        .accessibilityHint("Swipe up or down to inspect each minute.")
        .accessibilityAdjustableAction{direction in
            let buckets=activity.buckets
            guard !buckets.isEmpty else{return}
            let current=buckets.firstIndex{$0.id==selectedID} ?? buckets.count-1
            selectedID=buckets[max(0,min(buckets.count-1,current+(direction == .increment ? 1:-1)))].id
        }
        .overlay {
            if activity.buckets.allSatisfy({$0.processedSeconds==0}) {
                Text("No audio finished in this hour").font(.caption).foregroundStyle(DeepTheme.muted).allowsHitTesting(false)
            }
        }
    }
    private func select(at x:Double,width:Double) {
        guard width>0,!activity.buckets.isEmpty else{return}
        let index=max(0,min(activity.buckets.count-1,Int(x/width*Double(activity.buckets.count))))
        let id=activity.buckets[index].id
        if selectedID != id {selectedID=id}
    }
}
private struct ActivityWindowFooter:View {
    let sampledAt:Date?
    var body:some View {
        SwiftUI.TimelineView(.periodic(from:.now,by:15)){context in
            let stale=sampledAt.map{context.date.timeIntervalSince($0)>45} ?? true
            HStack {
                Text(stale ? "Saved hour":"60 min ago")
                Spacer()
                if stale,let sampledAt {
                    Text("As of "+sampledAt.formatted(date:.omitted,time:.shortened)).foregroundStyle(DeepTheme.warning)
                }else{Text("Now")}
            }.font(.caption2).foregroundStyle(DeepTheme.muted)
        }
    }
}

private struct ServerProcessingIndicator:View {
    let model:CollectorModel
    var body:some View {
        SwiftUI.TimelineView(.periodic(from:.now,by:5)){context in
            if model.isServerWorking(at:context.date){ProgressView().controlSize(.small).accessibilityLabel("Server is transcribing")}
        }
    }
}
