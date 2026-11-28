import Foundation
#if canImport(UIKit)
import UIKit
#endif
#if SWIFT_PACKAGE
import CollectorCore
#endif

final class BackgroundUploads:NSObject,URLSessionDataDelegate {
    static let shared=BackgroundUploads()
    var store:PageStore?
    var completion:(()->Void)?
    var onResult:((Bool)->Void)?
    private var received=[Int:Data]()
    private lazy var session:URLSession = {
        #if os(iOS)
        let c=URLSessionConfiguration.background(withIdentifier:(Bundle.main.bundleIdentifier ?? "PendantCollector")+".uploads")
        c.sessionSendsLaunchEvents=true;c.isDiscretionary=false
        #else
        let c=URLSessionConfiguration.default
        #endif
        c.waitsForConnectivity=true;c.timeoutIntervalForResource=300
        return URLSession(configuration:c,delegate:self,delegateQueue:OperationQueue.main)
    }()
    func schedule(_ upload:PendingUpload,base:URL,token:String) async {
        let existing=await session.allTasks
        guard !existing.contains(where:{$0.taskDescription==upload.id}) else{return}
        var request=URLRequest(url:base.appendingPathComponent("api/archive/chunks"));request.httpMethod="POST"
        request.setValue("Bearer "+token,forHTTPHeaderField:"Authorization")
        request.setValue("application/json",forHTTPHeaderField:"Content-Type")
        let task=session.uploadTask(with:request,fromFile:upload.file);task.taskDescription=upload.id;task.resume()
    }
    func urlSession(_ session:URLSession,dataTask:URLSessionDataTask,didReceive data:Data) {
        if (received[dataTask.taskIdentifier]?.count ?? 0)+data.count<65536 {received[dataTask.taskIdentifier,default:Data()].append(data)}
    }
    func urlSession(_ session:URLSession,task:URLSessionTask,didCompleteWithError error:Error?) {
        let body=received.removeValue(forKey:task.taskIdentifier)
        let status=(task.response as? HTTPURLResponse)?.statusCode
        let success=error==nil && status==200 && (body.flatMap{try? JSONSerialization.jsonObject(with:$0)} as? [String:Any])?["stored"] as? Bool==true
        guard let id=task.taskDescription else{return}
        Task { @MainActor in
            do {if success {try await store?.markUploaded(id:id)};onResult?(success)}
            catch {onResult?(false)}
        }
    }
    func urlSessionDidFinishEvents(forBackgroundURLSession session:URLSession) {
        DispatchQueue.main.async {self.completion?();self.completion=nil}
    }
    func activate(){_=session}
}
#if os(iOS)
final class CollectorAppDelegate:NSObject,UIApplicationDelegate {
    func application(_ application:UIApplication,handleEventsForBackgroundURLSession identifier:String,completionHandler:@escaping()->Void) {
        BackgroundUploads.shared.completion=completionHandler;BackgroundUploads.shared.activate()
    }
}
#endif
