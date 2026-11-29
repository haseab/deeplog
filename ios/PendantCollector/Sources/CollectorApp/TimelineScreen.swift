import SwiftUI

struct ArchiveTimelineScreen:View {
    let model:CollectorModel
    @ObservedObject var session:CollectorSession
    @Binding var selection:Int
    @StateObject private var archive=ArchiveModel()
    @Environment(\.scenePhase) private var scenePhase
    @State private var path=[String]()
    private struct RefreshKey:Equatable {
        let day:Date
        let active:Bool
    }
    private var refreshKey:RefreshKey {
        RefreshKey(day:Calendar.current.startOfDay(for:archive.day),active:selection==0 && scenePhase == .active && path.isEmpty)
    }
    var body:some View {
        NavigationStack(path:$path) {
            List {
                if archive.loading && archive.conversations.isEmpty {
                    ForEach(0..<4,id:\.self){_ in
                        HStack(alignment:.top,spacing:18) {
                            RoundedRectangle(cornerRadius:4).fill(DeepTheme.ink.opacity(0.07)).frame(width:48,height:18)
                            VStack(alignment:.leading,spacing:10) {
                                RoundedRectangle(cornerRadius:4).fill(DeepTheme.ink.opacity(0.08)).frame(height:17)
                                RoundedRectangle(cornerRadius:4).fill(DeepTheme.ink.opacity(0.04)).frame(height:40)
                            }
                        }.padding(.vertical,18).listRowSeparator(.hidden).listRowBackground(Color.clear).accessibilityLabel("Loading conversation")
                    }
                }else if archive.conversations.isEmpty {
                    ContentUnavailableView {
                        Label("A quiet day",systemImage:"text.bubble")
                    } description:{
                        Text("Your conversations will appear here when their transcripts are ready.")
                    } actions:{
                        if !Calendar.current.isDateInToday(archive.day) {Button("Back to today"){archive.day=Date()}}
                    }.listRowSeparator(.hidden).listRowBackground(Color.clear).padding(.top,35)
                }else{
                    ForEach(Array(archive.conversations.enumerated()),id:\.element.id){index,conversation in
                        NavigationLink(value:conversation.id) {
                            ConversationTimelineRow(conversation:conversation,last:index==archive.conversations.count-1)
                        }
                        .buttonStyle(.plain)
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top:0,leading:20,bottom:0,trailing:16))
                    }
                }
                if let cursor=archive.nextCursor {
                    HStack(spacing:9) {
                        if archive.loading {ProgressView().controlSize(.small)}
                        Button(archive.loading ? "Loading earlier…":"Load earlier conversations"){Task{await archive.load(session,append:true)}}
                            .font(.caption).disabled(archive.loading)
                    }.frame(maxWidth:.infinity).padding(.vertical,16)
                        .listRowSeparator(.hidden).listRowBackground(Color.clear)
                        .task(id:cursor){guard refreshKey.active else{return};await archive.load(session,append:true)}
                }
                if !archive.error.isEmpty {
                    Label(archive.error,systemImage:"wifi.slash").font(.caption).foregroundStyle(.secondary)
                        .listRowSeparator(.hidden).listRowBackground(Color.clear)
                }
                if let at=archive.cachedAt,!archive.conversations.isEmpty {
                    Text("Updated "+at.formatted(date:.omitted,time:.shortened))
                        .font(.caption2).foregroundStyle(.tertiary).frame(maxWidth:.infinity).padding(.vertical,8)
                        .listRowSeparator(.hidden).listRowBackground(Color.clear)
                }
            }
            .listStyle(.plain).scrollContentBackground(.hidden)
            .background(DeepTheme.background)
            .safeAreaInset(edge:.top,spacing:0) {
                VStack(spacing:14) {
                    TimelineDayHeader(day:$archive.day,count:archive.conversations.count,loading:archive.loading)
                    Button{selection=1}label:{CaptureIndicator(model:model)}.buttonStyle(.plain)
                }.padding(.horizontal,20).padding(.top,8).padding(.bottom,18)
                    .background(DeepTheme.background)
                    .overlay(alignment:.bottom){Rectangle().fill(DeepTheme.line).frame(height:1)}
            }
            .navigationTitle("Timeline").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !Calendar.current.isDateInToday(archive.day) {
                    ToolbarItem(placement:.topBarTrailing){Button("Today"){archive.day=Date()}.font(.subheadline)}
                }
            }
            .navigationDestination(for:String.self){id in
                if let conversation=archive.conversations.first(where:{$0.id==id}) {
                    TranscriptView(conversation:conversation,session:session)
                }
            }
            .refreshable{await archive.load(session,refresh:true)}
            .task(id:refreshKey) {
                guard refreshKey.active else{return}
                await archive.load(session,refresh:archive.loadedDay==refreshKey.day)
                while !Task.isCancelled {
                    try? await Task.sleep(for:.seconds(20))
                    if !Task.isCancelled {await archive.load(session,refresh:true)}
                }
            }
        }
    }
}
private struct TimelineDayHeader:View {
    @Binding var day:Date
    let count:Int
    let loading:Bool
    @State private var showingCalendar=false
    var body:some View {
        HStack(spacing:16) {
            Button{move(-1)}label:{Image(systemName:"chevron.left").font(.system(size:14,weight:.semibold)).frame(width:36,height:42)}
                .accessibilityLabel("Previous day")
            Button{showingCalendar=true}label:{
                VStack(spacing:4) {
                    HStack(spacing:7) {
                        Text(Calendar.current.isDateInToday(day) ? "Today":day.formatted(.dateTime.weekday(.wide)))
                            .font(.system(size:23,weight:.semibold))
                        Image(systemName:"chevron.down").font(.caption2.weight(.semibold))
                    }.foregroundStyle(.primary)
                    Text(day.formatted(.dateTime.month(.abbreviated).day())+" · "+(loading && count==0 ? "Loading":count==1 ? "1 conversation":"\(count) conversations"))
                        .font(.caption).foregroundStyle(.secondary)
                }.frame(maxWidth:.infinity)
            }.buttonStyle(.plain).accessibilityLabel("Choose recording date")
            Button{move(1)}label:{Image(systemName:"chevron.right").font(.system(size:14,weight:.semibold)).frame(width:36,height:42)}
                .disabled(Calendar.current.isDateInToday(day)).accessibilityLabel("Next day")
        }
        .sheet(isPresented:$showingCalendar) {
            NavigationStack {
                DatePicker("Recording date",selection:$day,in:...Date(),displayedComponents:.date)
                    .datePickerStyle(.graphical).padding()
                    .toolbar{ToolbarItem(placement:.confirmationAction){Button("Done"){showingCalendar=false}}}
            }.presentationDetents([.medium])
        }
    }
    private func move(_ value:Int){if let next=Calendar.current.date(byAdding:.day,value:value,to:day){day=next}}
}
private struct ConversationTimelineRow:View {
    let conversation:Conversation
    let last:Bool
    @ScaledMetric(relativeTo:.caption) private var railWidth:CGFloat=59
    var body:some View {
        HStack(alignment:.top,spacing:15) {
            VStack(alignment:.trailing,spacing:6) {
                Text(conversation.start,format:.dateTime.hour().minute()).font(.system(.caption,design:.monospaced).weight(.medium))
                    .fixedSize(horizontal:true,vertical:false)
                if conversation.end>conversation.start {
                    Text(AudioTime.text(conversation.end.timeIntervalSince(conversation.start))).font(.caption2).foregroundStyle(.tertiary)
                }
            }.foregroundStyle(.secondary).frame(width:railWidth,alignment:.trailing).padding(.top,23)
            VStack(spacing:0) {
                Circle().fill(DeepTheme.ink.opacity(0.5)).frame(width:7,height:7).padding(.top,27)
                if !last {Rectangle().fill(DeepTheme.ink.opacity(0.12)).frame(width:1).frame(maxHeight:.infinity).padding(.top,7)}
            }.frame(width:7).accessibilityHidden(true)
            VStack(alignment:.leading,spacing:9) {
                Text(conversation.title).font(.headline).foregroundStyle(.primary).lineLimit(2)
                    .frame(maxWidth:.infinity,alignment:.leading)
                if !conversation.preview.isEmpty {
                    Text(conversation.preview).font(.subheadline).lineSpacing(3).foregroundStyle(.secondary).lineLimit(3)
                }
                HStack(spacing:7) {
                    Image(systemName:conversation.isCapture ? "waveform":"text.alignleft").font(.system(size:10))
                    Text(conversation.isCapture ? "Pendant":"Archive").font(.caption2)
                    if conversation.isStarred {Image(systemName:"star.fill").foregroundStyle(.orange).font(.caption2)}
                }.foregroundStyle(.tertiary)
            }.padding(.vertical,22)
        }
        .accessibilityElement(children:.combine)
    }
}
