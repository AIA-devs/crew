#if !targetEnvironment(macCatalyst)
import ActivityKit
import CrewKit

struct CrewCardAttributes: ActivityAttributes {
    typealias ContentState = CardDeck

    var kind: String = "questions"
}
#endif
