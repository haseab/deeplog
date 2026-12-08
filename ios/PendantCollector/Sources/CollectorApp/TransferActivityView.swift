import SwiftUI

struct PendantTransferActivityView:View {
    let model:CollectorModel
    @State private var selectedMinute:Int64?
    var body:some View {
        SwiftUI.TimelineView(.periodic(from:.now,by:2)){_ in
            let now=Date()
            let history=model.transferActivity,buckets=history.buckets(now:now)
            let saved=buckets.reduce(0){$0+$1.saved},replayed=buckets.reduce(0){$0+$1.replayed}
            let recent = !CollectionFeedback.stale(history.lastReceivedAt,now:now,after:10)
            let newPages = !CollectionFeedback.stale(history.lastSavedAt,now:now,after:10)
            let liveRecent = !CollectionFeedback.stale(model.lastLivePageAt,now:now,after:30)
            DeepCard {
                VStack(alignment:.leading,spacing:14) {
                    DeepSectionTitle(title:"Pendant → phone",icon:"arrow.down.to.line")
                    HStack(spacing:8) {
                        Circle().fill(model.enabled && model.isConnected && recent ? DeepTheme.success:DeepTheme.muted).frame(width:7,height:7)
                        Text(!model.enabled ? "Collection paused":!model.isConnected ? "Waiting for Bluetooth":liveRecent ? (model.backfillActive ? "Live audio + catch-up":"Receiving live audio"):recent ? (newPages ? "Saving pages":"Checking existing pages"):"Waiting for pages")
                            .font(.subheadline.weight(.medium))
                    }
                    HStack {
                        Label("\(saved.formatted()) new",systemImage:"square.fill").foregroundStyle(DeepTheme.accent)
                        Spacer()
                        Label("\(replayed.formatted()) duplicates",systemImage:"square.fill").foregroundStyle(DeepTheme.muted)
                    }.font(.caption).monospacedDigit()
                    chart(buckets:buckets,history:history).frame(height:80)
                    if let selected=buckets.first(where:{$0.id==selectedMinute}) {
                        HStack(alignment:.firstTextBaseline) {
                            Text(selected.date,format:.dateTime.hour().minute())
                            Spacer()
                            Text(history.isTracked(selected) ? "\(selected.saved) new · \(selected.replayed) duplicates":"Not tracked")
                        }.font(.caption).monospacedDigit()
                    }else{
                        HStack {
                            Text(now.timeIntervalSince(history.startedAt)>=3600 ? "60 min ago":"Tracking since "+history.startedAt.formatted(date:.omitted,time:.shortened))
                            Spacer();Text("Now")
                        }.font(.caption2).foregroundStyle(DeepTheme.muted)
                    }
                    HStack {
                        Text(model.savedPageCount.map{$0.formatted()+" on phone"} ?? "Checking inventory")
                            .foregroundStyle(DeepTheme.muted)
                        Spacer()
                        Text(model.missingPageCount.map{$0.formatted()+" missing"} ?? "—").monospacedDigit()
                    }.font(.subheadline)
                    if let retry=model.gapRecovery.retryAt,retry>now {
                        Text("Retry at "+retry.formatted(date:.omitted,time:.shortened)).font(.caption).foregroundStyle(DeepTheme.warning)
                    }
                    if CollectionFeedback.stale(model.storageObservedAt,now:now) {
                        Text("Device status out of date").font(.caption2).foregroundStyle(DeepTheme.warning)
                    }
                    if model.transferHistorySaveFailed {
                        Text("History could not be saved. Live counts are still shown.").font(.caption).foregroundStyle(DeepTheme.warning)
                    }
                }
            }
        }
    }
    private func chart(buckets:[TransferMinute],history:TransferActivity)->some View {
        Canvas{context,size in
            let peak=Double(max(1,buckets.map(\.total).max() ?? 0)),step=size.width/Double(buckets.count)
            for (index,bucket) in buckets.enumerated() {
                let x=Double(index)*step,width=max(1,step-2)
                guard bucket.total>0 else {
                    context.fill(Path(CGRect(x:x,y:size.height-1,width:width,height:1)),with:.color(DeepTheme.muted.opacity(history.isTracked(bucket) ? 0.3:0.1)))
                    continue
                }
                let height=max(3,size.height*Double(bucket.total)/peak),savedHeight=height*Double(bucket.saved)/Double(bucket.total)
                if bucket.saved>0 {
                    context.fill(Path(CGRect(x:x,y:size.height-savedHeight,width:width,height:savedHeight)),with:.color(DeepTheme.accent))
                }
                if bucket.replayed>0 {
                    context.fill(Path(CGRect(x:x,y:size.height-height,width:width,height:height-savedHeight)),with:.color(DeepTheme.muted.opacity(0.65)))
                }
                if bucket.id==selectedMinute {
                    context.stroke(Path(CGRect(x:x,y:size.height-height,width:width,height:height)),with:.color(DeepTheme.text),lineWidth:1)
                }
            }
        }
        .overlay {
            GeometryReader{geometry in
                Color.clear.contentShape(Rectangle())
                    .onTapGesture(coordinateSpace:.local){point in select(point.x,width:geometry.size.width,buckets:buckets)}
                    .simultaneousGesture(DragGesture(minimumDistance:12).onChanged{gesture in
                        guard abs(gesture.translation.width)>abs(gesture.translation.height)*1.2 else{return}
                        select(gesture.location.x,width:geometry.size.width,buckets:buckets)
                    })
            }
        }
        .overlay {
            if buckets.allSatisfy({$0.total==0}) {
                Text("Waiting for transfer activity").font(.caption).foregroundStyle(DeepTheme.muted).allowsHitTesting(false)
            }
        }
        .accessibilityElement(children:.ignore)
        .accessibilityLabel("Pendant to phone transfer history")
        .accessibilityValue(accessibilitySummary(buckets:buckets,history:history))
        .accessibilityHint("Swipe up or down to inspect each minute.")
        .accessibilityAdjustableAction{direction in
            let current=buckets.firstIndex{$0.id==selectedMinute} ?? buckets.count-1
            selectedMinute=buckets[max(0,min(buckets.count-1,current+(direction == .increment ? 1:-1)))].id
        }
    }
    private func select(_ x:CGFloat,width:CGFloat,buckets:[TransferMinute]) {
        guard width>0 else{return}
        selectedMinute=buckets[max(0,min(buckets.count-1,Int(x/width*CGFloat(buckets.count))))].id
    }
    private func accessibilitySummary(buckets:[TransferMinute],history:TransferActivity)->String {
        if let selected=buckets.first(where:{$0.id==selectedMinute}) {
            return selected.date.formatted(date:.omitted,time:.shortened)+", "+(history.isTracked(selected) ? "\(selected.saved) new, \(selected.replayed) duplicate pages":"not tracked")
        }
        return "\(buckets.reduce(0){$0+$1.saved}) new and \(buckets.reduce(0){$0+$1.replayed}) duplicate pages in the displayed hour"
    }
}
