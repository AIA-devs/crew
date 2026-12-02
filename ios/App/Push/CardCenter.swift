#if !targetEnvironment(macCatalyst)
import ActivityKit
import CrewKit
import Foundation

@MainActor
final class CardCenter {
    private let model: CrewModel
    private let push: PushCenter

    init(model: CrewModel, push: PushCenter) {
        self.model = model
        self.push = push
    }

    func install() {
        CardAnswerHook.handler = { [weak self] (answer: CardAnswer) in
            await self?.answer(answer)
        }
        model.onCardsIdle = { [weak self] in
            self?.endAll()
        }
        let connection = model.connection
        let info = ActivityAuthorizationInfo()
        let enabled: Bool = info.areActivitiesEnabled
        Task { await connection.setLiveActivities(enabled) }
        Task {
            for await enabled in info.activityEnablementUpdates {
                await connection.setLiveActivities(enabled)
            }
        }
        if #available(iOS 18.0, *) {
            Task {
                for await token in Activity<CrewCardAttributes>.pushToStartTokenUpdates {
                    await connection.setLiveActivityToken(PushToken.hex(token))
                }
            }
        }
    }

    func answer(_ answer: CardAnswer) async {
        let activity: Activity<CrewCardAttributes>? = Activity<CrewCardAttributes>.activities.first { (candidate: Activity<CrewCardAttributes>) in
            candidate.content.state.question(agentId: answer.agentId, questionId: answer.questionId) != nil
        }
        if answer.test {
            await activity?.end(nil, dismissalPolicy: .immediate)
            return
        }
        guard !answer.value.isEmpty else { return }
        let before: CardDeck? = activity?.content.state
        if let activity, let before {
            await show(before.answering(agentId: answer.agentId, questionId: answer.questionId), on: activity)
        }
        let result: AckResult = await push.deliver { (connection: CrewConnection) in
            await connection.answer(agentId: answer.agentId, questionId: answer.questionId, value: answer.value)
        }
        guard !result.reachedServer, let before, let question = before.question(agentId: answer.agentId, questionId: answer.questionId) else { return }
        await restore(question, deck: before, activity: activity)
    }

    func endAll() {
        let activities: [Activity<CrewCardAttributes>] = Activity<CrewCardAttributes>.activities
        guard !activities.isEmpty else { return }
        Task {
            for activity in activities {
                await activity.end(ActivityContent(state: CardDeck.empty, staleDate: nil), dismissalPolicy: .immediate)
            }
        }
    }

    private func show(_ deck: CardDeck, on activity: Activity<CrewCardAttributes>) async {
        let content = ActivityContent(state: deck, staleDate: nil)
        if deck.isOver {
            await activity.end(content, dismissalPolicy: .immediate)
        } else {
            await activity.update(content)
        }
    }

    private func restore(_ question: CardQuestion, deck: CardDeck, activity: Activity<CrewCardAttributes>?) async {
        if let activity, activity.activityState == .active || activity.activityState == .stale {
            await activity.update(ActivityContent(state: activity.content.state.restoring(question), staleDate: nil))
            return
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        _ = try? Activity<CrewCardAttributes>.request(attributes: CrewCardAttributes(), content: ActivityContent(state: deck, staleDate: nil), pushType: nil)
    }
}
#endif
