import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    @Suite("Spending from your Mac") struct Spending {
        @Test func spendingIsOptionalAndDoesNotDependOnSavedChats() throws {
            let legacy: JSONValue = ["total": ["messages": 0], "daily": []]
            #expect(try #require(HQMacUsage(legacy, asked: 7)).spending == nil)
            let answer: JSONValue = [
                "total": ["messages": 0], "daily": [],
                "spending": [
                    "estimated": 0.125, "reported": 1, "priced": 2, "unknown": 1,
                    "input": 140, "output": 60, "scope": ["daily": 1, "today": 1.125, "month": 3],
                    "shared": ["monthly": 20, "today": 2, "month": 12, "review": 3]
                ]
            ]
            let usage = try #require(HQMacUsage(answer, asked: 7))
            let spend = try #require(usage.spending)
            #expect(usage.isEmpty && spend.tokens == 200 && spend.reported + spend.estimated == 1.125)
            #expect(spend.scope.reached && spend.shared?.reached == false)
            #expect(spend.shared?.review == true && spend.unknown == 1)
        }
    }
}
