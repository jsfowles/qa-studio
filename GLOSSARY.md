# QA Studio

Reviewers leave comments on deployed previews of a website, and the developer works through them round by round.

## Language

**Project**:
A website under review, tied to one code repository.
_Avoid_: site, repo

**Preview**:
A deployed build of a project that a reviewer can open in a browser, such as the build for one pull request.
_Avoid_: deploy, staging, review page

**Reviewer**:
A signed-in person who sends comments.
_Avoid_: user, tester, submitter

**Comment**:
One piece of review that a reviewer writes and pins to an element on a preview page. It can carry markup, an image or a recording link.
_Avoid_: annotation, feedback, note, issue

**Draft**:
A comment that has not been sent. It exists only in the reviewer's browser.
_Avoid_: saved comment, local comment

**Round**:
The comments a reviewer sends together. Rounds are numbered within their session, in the order they were sent.
_Avoid_: submission, batch, review

**Session**:
All the rounds about one piece of work on a project. Rounds belong to the same session when they share a ticket, or failing that a pull request, or failing that a branch.
_Avoid_: thread, review, using "session" for a reviewer's signed-in state (say "sign-in")

**Export**:
A JSON copy of comments that a reviewer takes out of the widget by hand.
_Avoid_: feedback file, JSON dump

**Grant**:
Time-limited permission for a signed-in reviewer to send rounds from one preview.
_Avoid_: token, session, access

**Hand-off**:
Passing a round to the developer who will fix it. A round is "to review" until it is handed off.
_Avoid_: delivery, export
