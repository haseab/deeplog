import SwiftUI

struct PendantActivityView: View {
    @ObservedObject var model: CollectorModel
    @State private var selectedID: String?
    var body: some View {
        DeepCard {
            SwiftUI.TimelineView(.periodic(from:.now,by:1)) { context in
                VStack(alignment:.leading,spacing:18) {
                    reception(now:context.date)
                    if let activity=model.serverProgress?.activity {
                        HStack(alignment:.firstTextBaseline) {
                            VStack(alignment:.leading,spacing:5) {
                                Text(total(activity)).font(.system(size:34,weight:.semibold,design:.rounded)).monospacedDigit()
                                Text("audio processed · all time").font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer(minLength:8)
                            if (model.serverProgress?.processing ?? 0)>0 {
                                ProgressView().controlSize(.small).accessibilityLabel("Transcribing")
                            }
                        }
                        VStack(alignment:.leading,spacing:10) {
                            HStack {
                                Text("Past hour").font(.subheadline.weight(.medium))
                                Spacer()
                                Text(AudioTime.text(activity.processedLastHourSeconds)).font(.subheadline).monospacedDigit()
                            }
                            chart(activity)
                            if let selected=activity.buckets.first(where:{$0.id==selectedID}) {
                                HStack {
                                    Text(ArchiveTime.date(selected.at) ?? .distantPast,format:.dateTime.hour().minute())
                                    Spacer()
                                    Text("\(AudioTime.text(selected.processedSeconds)) processed")
                                }.font(.caption).monospacedDigit()
                            }else{
                                HStack {
                                    Text("60 min ago")
                                    Spacer()
                                    Text("Now")
                                }.font(.caption2).foregroundStyle(.secondary)
                            }
                        }
                        VStack(alignment:.leading,spacing:5) {
                            if activity.unmeasuredRecordings>0 {
                                Text("Earlier audio is still being measured. This total includes confirmed durations.")
                            }else{
                                Text("Each bar shows audio finished in one minute. Retries count once.")
                            }
                            if let sampled=ArchiveTime.date(activity.sampledAt),context.date.timeIntervalSince(sampled)>45 {
                                HStack(spacing:4) {
                                    Image(systemName:"clock")
                                    Text("Last confirmed")
                                    Text(sampled,style:.relative)
                                    Text("ago")
                                }.foregroundStyle(.orange)
                            }
                        }.font(.caption).foregroundStyle(.secondary)
                    }else{
                        HStack(spacing:10) {
                            ProgressView().controlSize(.small)
                            Text("Checking confirmed audio time…").font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
    }
    private func total(_ activity:ConfirmedActivity)->String {
        if activity.processedSeconds==0 && activity.unmeasuredRecordings>0 {return "Measuring"}
        return AudioTime.text(activity.processedSeconds)
    }
    @ViewBuilder private func reception(now:Date)->some View {
        let receiving=model.enabled && model.isConnected && AudioTime.isReceiving(last:model.lastAudioReceived,now:now)
        HStack(spacing:9) {
            Image(systemName:receiving ? "arrow.down.circle.fill":"circle")
                .foregroundStyle(receiving ? Color.green:Color.secondary)
                .symbolEffect(.bounce,value:model.lastAudioReceived)
                .accessibilityHidden(true)
            VStack(alignment:.leading,spacing:3) {
                Text(receiving ? "Receiving audio":model.enabled ? (model.isConnected ? "Ready for audio":"Waiting for Pendant"):"Syncing paused")
                    .font(.subheadline.weight(.medium))
                if let last=model.lastAudioReceived {
                    HStack(spacing:3) {
                        Text("Last audio saved")
                        Text(last,style:.relative)
                        Text("ago")
                    }.font(.caption).foregroundStyle(.secondary)
                }else{
                    Text("Lights up when new audio is saved on your phone.").font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength:0)
        }
    }
    private func chart(_ activity:ConfirmedActivity)->some View {
        let buckets=activity.buckets
        let peak=max(1,buckets.map(\.processedSeconds).max() ?? 0)
        return GeometryReader { geometry in
            HStack(alignment:.bottom,spacing:2) {
                ForEach(buckets) { bucket in
                    RoundedRectangle(cornerRadius:1.5)
                        .fill(bucket.id==selectedID ? Color.green:DeepTheme.ink.opacity(bucket.processedSeconds>0 ? 0.85:0.08))
                        .frame(maxWidth:.infinity)
                        .frame(height:bucket.processedSeconds>0 ? max(3,70*bucket.processedSeconds/peak):1)
                }
            }
            .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.bottom)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance:0).onChanged { gesture in
                guard !buckets.isEmpty,geometry.size.width>0 else{return}
                let index=max(0,min(buckets.count-1,Int(gesture.location.x/geometry.size.width*Double(buckets.count))))
                selectedID=buckets[index].id
            })
            .accessibilityElement(children:.ignore)
            .accessibilityLabel("Audio processed during the past hour")
            .accessibilityValue(AudioTime.text(activity.processedLastHourSeconds))
            .accessibilityHint("Swipe up or down to inspect each minute.")
            .accessibilityAdjustableAction { direction in
                guard !buckets.isEmpty else{return}
                let current=buckets.firstIndex(where:{$0.id==selectedID}) ?? buckets.count-1
                let index=max(0,min(buckets.count-1,current+(direction == .increment ? 1:-1)))
                selectedID=buckets[index].id
            }
            if buckets.allSatisfy({$0.processedSeconds==0}) {
                Text("No audio finished in this hour").font(.caption).foregroundStyle(.secondary)
                    .frame(maxWidth:.infinity,maxHeight:.infinity).allowsHitTesting(false)
            }
        }.frame(height:76)
    }
}

