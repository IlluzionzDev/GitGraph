/** What is asked of GitHub's GraphQL API. */

const PERSON = `login avatarUrl(size: 64)`

/**
 * What a row in the list shows. GitHub's own \`reviewDecision\` is left out on purpose: for fifty
 * pull requests it takes several seconds, and everything else together less than two.
 */
const SUMMARY = `
fragment Summary on PullRequest {
  id number title state isDraft createdAt updatedAt baseRefName headRefName isCrossRepository totalCommentsCount
  author { ${PERSON} }
  headRepositoryOwner { login }
  labels(first: 10) { nodes { name color } }
  statusCheckRollup { state }
  latestOpinionatedReviews(first: 10, writersOnly: true) { nodes { state author { ${PERSON} } } }
}`

export const PULLS = `
query Pulls($owner: String!, $name: String!, $states: [PullRequestState!], $first: Int!, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequests(first: $first, after: $after, states: $states, orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { ...Summary }
    }
  }
}${SUMMARY}`

export const SEARCH_PULLS = `
query SearchPulls($query: String!, $first: Int!, $after: String) {
  viewer { login }
  search(type: ISSUE, query: $query, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ...Summary }
  }
}${SUMMARY}`

export const PULL_SUMMARY = `
query PullSummary($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ...Summary } }
}${SUMMARY}`

export const PULL = `
query Pull($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod
    pullRequest(number: $number) {
      ...Summary
      url bodyHTML additions deletions changedFiles baseRefOid headRefOid
      mergeable mergeStateStatus isMergeQueueEnabled reviewDecision
      viewerCanUpdate viewerCanClose viewerCanReopen viewerDidAuthor
      mergedBy { ${PERSON} }
      milestone { title }
      assignees(first: 20) { nodes { ${PERSON} } }
      commits { totalCount }
      latestReviews(first: 30) { nodes { state author { ${PERSON} } } }
      reviewRequests(first: 30) {
        nodes { requestedReviewer { ... on Actor { ${PERSON} } ... on Team { name teamAvatar: avatarUrl(size: 64) } } }
      }
      reviews(first: 1, states: PENDING) { nodes { id comments { totalCount } } }
      checks: statusCheckRollup {
        contexts(first: 100) {
          nodes {
            type: __typename
            ... on CheckRun {
              id databaseId name status conclusion title startedAt completedAt detailsUrl
              checkSuite { app { name } workflowRun { databaseId workflow { name } } }
            }
            ... on StatusContext { id context state: state description targetUrl createdAt }
          }
        }
      }
    }
  }
}${SUMMARY}`

const EVENTS = [
  'ISSUE_COMMENT', 'PULL_REQUEST_REVIEW', 'PULL_REQUEST_COMMIT', 'HEAD_REF_FORCE_PUSHED_EVENT', 'MERGED_EVENT', 'CLOSED_EVENT',
  'REOPENED_EVENT', 'READY_FOR_REVIEW_EVENT', 'CONVERT_TO_DRAFT_EVENT', 'REVIEW_REQUESTED_EVENT', 'RENAMED_TITLE_EVENT'
]

export const CONVERSATION = `
query Conversation($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      timelineItems(last: 100, itemTypes: [${EVENTS.join(', ')}]) {
        pageInfo { hasPreviousPage }
        nodes {
          type: __typename
          ... on IssueComment { id bodyHTML createdAt author { ${PERSON} } }
          ... on PullRequestReview { id state bodyHTML createdAt submittedAt author { ${PERSON} } }
          ... on PullRequestCommit { id commit { oid messageHeadline committedDate author { name user { login } } } }
          ... on HeadRefForcePushedEvent { id createdAt actor { ${PERSON} } afterCommit { abbreviatedOid } }
          ... on MergedEvent { id createdAt actor { ${PERSON} } mergeRefName }
          ... on ClosedEvent { id createdAt actor { ${PERSON} } }
          ... on ReopenedEvent { id createdAt actor { ${PERSON} } }
          ... on ReadyForReviewEvent { id createdAt actor { ${PERSON} } }
          ... on ConvertToDraftEvent { id createdAt actor { ${PERSON} } }
          ... on ReviewRequestedEvent {
            id createdAt actor { ${PERSON} }
            requestedReviewer { ... on Actor { login } ... on Team { name } }
          }
          ... on RenamedTitleEvent { id createdAt actor { ${PERSON} } currentTitle }
        }
      }
      reviewThreads(first: 100) {
        nodes {
          id path isResolved isOutdated line startLine diffSide startDiffSide originalLine
          viewerCanReply viewerCanResolve viewerCanUnresolve
          comments(first: 60) {
            nodes { id bodyHTML createdAt state diffHunk viewerDidAuthor author { ${PERSON} } pullRequestReview { id } }
          }
        }
      }
    }
  }
}`

export const PULL_FORM = `
query PullForm($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequestTemplates { filename body }
    parent { nameWithOwner }
  }
}`

/** Branches with this name in forks are found as well. */
export const PULLS_FROM = `
query PullsFrom($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...Summary } }
  }
}${SUMMARY}`

export const COMMITS = `
query Commits($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 100) {
        nodes {
          commit { oid messageHeadline committedDate author { name avatarUrl(size: 64) } statusCheckRollup { state } }
        }
      }
    }
  }
}`

export const VIEWED_FILES = `
query ViewedFiles($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      files(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { path viewerViewedState } }
    }
  }
}`

/** Changes, by name. Each takes one input, and only its success matters. */
const change = (name: string): string => {
  const type = `${name[0]!.toUpperCase()}${name.slice(1)}Input`
  return `mutation Change($input: ${type}!) { ${name}(input: $input) { clientMutationId } }`
}

export const CHANGES = {
  addComment: change('addComment'),
  addPullRequestReview: change('addPullRequestReview'),
  addPullRequestReviewThread: change('addPullRequestReviewThread'),
  addPullRequestReviewThreadReply: change('addPullRequestReviewThreadReply'),
  submitPullRequestReview: change('submitPullRequestReview'),
  deletePullRequestReview: change('deletePullRequestReview'),
  deletePullRequestReviewComment: change('deletePullRequestReviewComment'),
  resolveReviewThread: change('resolveReviewThread'),
  unresolveReviewThread: change('unresolveReviewThread'),
  markFileAsViewed: change('markFileAsViewed'),
  unmarkFileAsViewed: change('unmarkFileAsViewed'),
  mergePullRequest: change('mergePullRequest'),
  closePullRequest: change('closePullRequest'),
  reopenPullRequest: change('reopenPullRequest'),
  convertPullRequestToDraft: change('convertPullRequestToDraft'),
  markPullRequestReadyForReview: change('markPullRequestReadyForReview')
}
export type Change = keyof typeof CHANGES
