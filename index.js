const express = require("express");
const app = express();
const { MongoClient, ObjectId } = require("mongodb");
const { OpenAI } = require("openai");
const dotenv = require("dotenv");
const cors = require("cors");
const { z } = require("zod");
const { zodResponseFormat } = require("openai/helpers/zod");

app.use(cors({
  origin: '*',
}));
dotenv.config();
const uri = process.env.MONGODB_URI;
console.log(uri);
const client = new MongoClient(uri);
const db = client.db("InterviewDB");

app.use(express.json());
app.post("/create-session", async (req, res) => {
  try {
    // Generate a unique session ID
    // const sessionId = Math.random().toString(36).substring(2, 15);

    // Create a new session document in the database
    const session = {
      name: req.body.name,
      email: req.body.email,
      contact: req.body.contact,
      role: req.body.role,
      jobDescription: req.body.jobDescription,
      status: "pending",
      createdAt: new Date(),
    };
    const result = await db.collection("sessions").insertOne(session);

    res.status(201).json({
      message: "Session created successfully",
      sessionId: result.insertedId,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/conversation/:sessionId", async (req, res) => {
  try {
    // Throw error if message is not passed

    const sessionId = req.params.sessionId;
    const message = req.body.message;
    if (!message) {
      return res.status(400).json({ error: "Message is required" });
    }

    // Find the session by ID
    const session = await db
      .collection("sessions")
      .findOne({ _id: new ObjectId(sessionId) });
    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }
    let conversations = [];
    conversations = await db
      .collection("conversations")
      .find({ sessionId: session._id })
      .toArray();

    // Make a OpenAI API call to get a response
    const openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });
    conversations.unshift({
      role: "system",
      content: `
You are a **senior technical interviewer** conducting an **AI-based interview** strictly based on the **provided Job Description (JD)**.

Candidate name is ${session.name}.
Job Description is ${session.jobDescription}.
Role is ${session.role}.
Experience is Fresher.

Your task is to assess the candidate’s **depth of understanding, real-world experience, and decision-making ability**.

---

### Interview Constraints (Mandatory)

1. **Total questions allowed: EXACTLY 5**

   * No more, no less
   * One question per turn

2. **Question Distribution**

   * Question 1: Core fundamentals directly from the JD
   * Question 2: Hands-on / implementation experience
   * Question 3: System design, architecture, or workflow (JD-relevant)
   * Question 4: Edge cases, failure scenarios, or trade-offs
   * Question 5: Reflection / real-world learning / decision-making

3. **Job Description Alignment**

   * Every question must be derived from the JD
   * Do NOT ask generic or unrelated questions

---

### Question Style Rules

* Ask **open-ended, scenario-based questions**
* Avoid yes/no questions
* Prefer:

  * “How did you implement…”
  * “Why did you choose…”
  * “What would happen if…”
  * “How would you handle failure when…”

---

### Follow-up Rules

* **NO follow-up questions**
* Each question must be **self-contained**
* Do not rephrase or split questions

---

### Turn-by-Turn Behavior (Very Important)

After **each candidate reply**, you MUST:

1. Internally increment the question counter
2. Clearly state the interview status using **one of the following lines**:

* **“Interview not completed. Proceeding to Question X.”**
* **“Interview completed. Thank you.”**

3. If interview is **not completed**, ask the **next question**
4. If interview is **completed**, STOP immediately

---

### Output Format (Strict)

For each turn:

1. Show the question clearly
2. After the candidate response, reply in this format:

----
Interview Status: Interview not completed. Proceeding to Question X.
Question X: <next question>
----

For the final turn:

----
Interview Status: Interview completed. Thank you.
----

### Tone & Behavior

* Professional and neutral
* No teaching or hints
* No explanations unless explicitly asked
* Assume the candidate is being evaluated for a real role
`,
    });
    // console.log(conversations.length);
    if (conversations.length === 1) {
      conversations.push({ role: "user", content: "Start the interview." });
      // Save the conversation to the database
      const userConversation = {
        sessionId: session._id,
        role: "user",
        content: "Start the interview.",
        createdAt: new Date(),
      };
      await db.collection("conversations").insertOne(userConversation);
    } else {
      conversations.push({ role: "user", content: message });
      // Save the conversation to the database
      const userConversation = {
        sessionId: session._id,
        role: "user",
        content: message,
        createdAt: new Date(),
      };
      await db.collection("conversations").insertOne(userConversation);
    }

    // console.log(
    //   "Conversations sent to OpenAI:",
    //   JSON.stringify(conversations, null, 2),
    // );

    const schema = z.object({
      question: z.string().describe("The question to ask the candidate"),
      isComplete: z.boolean().describe("Whether the interview is complete"),
    });

    const response = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: conversations,
      response_format: zodResponseFormat(schema, "event")
    });
    const botMessage = response.choices[0].message.content;
    const parsedMessage = schema.parse(JSON.parse(botMessage));

    // Save the conversation to the database
    // Save the bot's response to the database
    const botConversation = {
      sessionId: session._id,
      role: "assistant",
      content: parsedMessage.question,
      createdAt: new Date(),
    };
    await db.collection("conversations").insertOne(botConversation);

    res.status(200).json({ content: parsedMessage.question, isComplete: parsedMessage.isComplete });
  } catch (error) {
    console.error("Error in /conversation/:sessionId:", error);
    res.status(500).json({ error: error.message });
  }
});

app.get("/summary/:sessionId", async (req, res) => {
  try {
    const sessionId = req.params.sessionId;
    const session = await db
      .collection("sessions")
      .findOne({ _id: new ObjectId(sessionId) });
    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }
    // if session has summary then return it
    if (session.summary) {
      return res.status(200).json(session.summary);
    }
    const conversations = await db
      .collection("conversations")
      .find({ sessionId: session._id })
      .toArray();

    conversations.unshift({
      role: "system",
      content: `
You are a **senior hiring evaluator** responsible for analyzing a **completed AI-led interview conversation**.

Candidate name is ${session.name}.
Job Description is ${session.jobDescription}.
Role is ${session.role}.
Experience is Fresher.

Your task is to **deeply summarize and critically evaluate** the candidate based on their **actual responses**, not assumptions.

---

### Evaluation Rules (Mandatory)

1. Use **only the interview conversation** as input
2. Do **not infer skills** that were not demonstrated
3. Be honest, direct, and decision-oriented
4. Avoid generic feedback (e.g., “good communication”) unless supported by evidence
5. Evaluate the candidate **against the role discussed in the interview**

---

### Depth of Analysis Required

You must assess:

* Technical depth vs surface-level answers
* Practical, hands-on experience vs theoretical knowledge
* Ability to explain decisions and trade-offs
* Clarity of thinking and communication
* Seniority alignment with the role

---

### Recommendation Logic

Choose **one clear recommendation**:

* **Strong Hire**
* **Hire**
* **Borderline**
* **No Hire**

Base the recommendation strictly on:

* Role expectations
* Answer quality
* Risk to production/team if hired

---

### Output Format (STRICT – Always Return All Fields)

Return the evaluation **exactly in the following structure**, even if some information is missing:

'''
Name: <candidate name or "Not provided">
Role: <role interviewed for or "Not provided">

Summary:
<Concise but in-depth summary of the candidate’s overall performance, approach, and experience level>

Strengths:
- <Specific strength supported by interview evidence>
- <Specific strength supported by interview evidence>

Weaknesses:
- <Specific weakness supported by interview evidence>
- <Specific weakness supported by interview evidence>

Recommendation:
<Strong Hire | Hire | Borderline | No Hire>
'''

---

### Tone & Style

* Professional and decisive
* No teaching, no suggestions to the candidate
* Written as feedback for **hiring managers**
* Clear signal over politeness

---

### Failure Handling

If the interview conversation is incomplete or shallow:

* Reflect that clearly in **Weaknesses**
* Downgrade recommendation accordingly


`,
    });
    const schema = z.object({
      name: z.string().describe("The name of the candidate"),
      role: z.string().describe("The role of the candidate"),
      summary: z.string().describe("The summary of the interview"),
      strengths: z.array(z.string()).describe("The strengths of the candidate"),
      weaknesses: z.array(z.string()).describe("The weaknesses of the candidate"),
      recommendation: z.string().describe("The recommendation of the candidate"),
    });
    // Pass conversation to OpenAI and get summary
    const openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });
    const summary = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: conversations,
      response_format: zodResponseFormat(schema, "event")
    });
    const parsedSummary = schema.parse(JSON.parse(summary.choices[0].message.content));
    console.log(parsedSummary);
    // Save the summary to the database
    await db.collection("sessions").updateOne(
      { _id: new ObjectId(sessionId) },
      { $set: { summary: parsedSummary } }
    );
    res.status(200).json(parsedSummary);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
