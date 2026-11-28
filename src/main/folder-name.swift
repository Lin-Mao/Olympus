// Optional on-device translation and summarization. Only the generated label goes
// to stdout. The title arrives through stdin so it stays out of process listings.
#if canImport(FoundationModels)
import FoundationModels

if #available(macOS 26.0, *), SystemLanguageModel.default.isAvailable,
   let text = readLine() {
    let instructions = """
    Translate the user input into a descriptive English title of 2 to 5 words about the subject. \
    Output only the title in English. Use an English noun phrase, like "Budget Planning" or \
    "Python Code Review". Omit personal names and private details.
    """
    let session = LanguageModelSession(instructions: instructions)
    let options = GenerationOptions(sampling: .greedy, maximumResponseTokens: 25)
    if let reply = try? await session.respond(to: text, options: options) {
        print(reply.content)
    }
}
#endif
