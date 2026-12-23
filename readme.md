<div align="center">

# Botpress

[![Discord](https://img.shields.io/badge/Join_Community-white?color=7289da&label=Discord&labelColor=6a7ec1&logo=discord&logoColor=FFF)](https://discord.gg/botpress)
[![YouTube Subscribe](https://img.shields.io/badge/YouTube-red?logo=youtube&logoColor=white)](https://www.youtube.com/c/botpress)
[![Documentation](https://img.shields.io/badge/Documentation-blue?logo=typescript&logoColor=white)](https://docs.botpress.com/)
[![@botpress/sdk](https://img.shields.io/badge/@botpress%2fsdk-black?logo=npm)](https://www.npmjs.com/package/@botpress/sdk)
[![@botpress/cli](https://img.shields.io/badge/@botpress%2fcli-black?logo=npm)](https://www.npmjs.com/package/@botpress/cli)

[Botpress](https://botpress.com) is the **AI agent platform for customer support**. It resolves complex tickets, takes action in your systems, and has no per-seat cost.

This repository is the open-source part of the platform: the integrations, SDK, CLI and plugins that developers use to build and extend AI agents for customer support.

[Cloud](https://app.botpress.cloud) •
[Documentation](https://docs.botpress.com/) •
[Integrations](#integrations) •
[Plugins](#plugins) •
[Devtools](#devtools) •
[Bots](#bots) •
[Contributing](#contributing)

<img src="https://user-images.githubusercontent.com/10071388/248040379-8aee1b03-c483-4040-8ee0-741554310e88.png" width="800">

</div>

## Integrations

The [`/integrations`](./integrations) folder contains all our public and open-source integrations. We invite the community to contribute to our integrations or to publish their own to the Botpress Hub.

### Customer Support Integrations

Botpress AI agents work inside the helpdesk and CRM your support team already uses. These integrations are maintained by Botpress:

| Integration                                                     | What it does                                                                                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [Zendesk](./integrations/zendesk)                               | Trigger workflows from ticket updates, manage tickets, access conversations and engage with customers |
| [Zendesk Messaging HITL](./integrations/zendesk-messaging-hitl) | Hand conversations off to human agents in Zendesk through Sunshine Conversations                      |
| [Freshdesk](./integrations/freshdesk)                           | Create, read, update, delete and search support tickets                                               |
| [Freshchat](./integrations/freshchat)                           | Hand conversations off to human agents in Freshchat                                                   |
| [Intercom](./integrations/intercom)                             | Engage with customers in real time with personalized messaging                                        |
| [Sunshine Conversations](./integrations/sunco)                  | Reach customers on an omnichannel messaging platform                                                  |
| [Salesforce](./integrations/salesforce)                         | Create, search, update and delete Salesforce objects                                                  |
| [HubSpot](./integrations/hubspot)                               | Manage contacts, tickets and more                                                                     |

Customers reach the same AI agent on [WhatsApp](./integrations/whatsapp), [Instagram](./integrations/instagram), [Messenger](./integrations/messenger), [Slack](./integrations/slack), [Microsoft Teams](./integrations/teams), [Telegram](./integrations/telegram), email and phone.

### Integration Quickstart

You can create an integration with the Botpress CLI without forking this repository:

```sh
npm install -g @botpress/cli
bp login
bp init --type integration --name my-integration --template hello-world
cd my-integration
npm install
bp build
```

Run `bp deploy` to deploy the integration privately to your workspace. See the [integration guide](https://docs.botpress.com/integrations/sdk/integration/getting-started/) to customize it or learn how to [publish it on the Botpress Hub](https://docs.botpress.com/integrations/sdk/integration/publish-your-integration-on-botpress-hub/).

## Bots

The [`/bots`](./bots) folder contains examples of bots built directly with the Botpress SDK, API client and CLI.

These examples are intended for advanced use cases and internal development. Both Botpress Studio and the Agent Development Kit (ADK) are built on top of the same SDK primitives.

For new AI agents, we recommend using [Botpress Studio](https://studio.botpress.cloud), the [ADK](https://docs.botpress.com/adk-v2/get-started/introduction/) or [Viber](https://docs.botpress.com/viber/get-started/quickstart/).

## Plugins

The [`/plugins`](./plugins) folder contains reusable building blocks for AI agents:

| Plugin                                                   | What it does                                                   |
| -------------------------------------------------------- | -------------------------------------------------------------- |
| [Human In The Loop (HITL)](./plugins/hitl)               | Transfer conversations to human agents                         |
| [Conversation Insights](./plugins/conversation-insights) | Add a title and a summary to each conversation                 |
| [Knowledge Connector](./plugins/knowledge-connector)     | Keep knowledge bases in sync with files from external services |

## Devtools

The [`/packages`](./packages) folder contains the developer tools used to build, deploy and manage bots, integrations and plugins on Botpress Cloud.

- The [**SDK**](./packages/sdk) provides the TypeScript primitives for building bots, integrations and plugins. [Documentation](https://docs.botpress.com/integrations/sdk/overview/)
- The [**CLI**](./packages/cli) lets you create, build and deploy projects from the command line. [Documentation](https://docs.botpress.com/integrations/sdk/cli-reference/)
- The [**API Client**](./packages/client) provides type-safe access to the Botpress Cloud APIs. [Documentation](https://docs.botpress.com/api-reference/)
- [**ZUI**](./packages/zui) is a fork of Zod 3 that lets you convert schemas to and from other formats, such as JSON Schema.

It also contains AI libraries you can use in your bots or in standalone TypeScript applications:

- [**Zai**](./packages/zai) uses LLMs to classify text, extract structured data and perform other AI tasks.
- [**Vai**](./packages/vai) extends Vitest with LLM-based assertions for evaluating AI responses.
- [**LLMz**](./packages/llmz) lets AI agents write and execute TypeScript to coordinate multiple tool calls. [Examples](./packages/llmz/examples)

## Contributing

We love contributions from the community!

We welcome pull requests and issues related to any code in this repository.

For bugs or features related to Botpress Cloud, you may create an issue on this repository, but keep in mind that you will get a faster response by talking to us on [Discord](https://discord.gg/botpress) instead!

For any problem related to on-premise Botpress v12, please see the [Botpress v12 repository](https://github.com/botpress/v12).

### Local Development

#### Prerequisites

The development environment requires the following tools to be installed:

- [`git`](https://git-scm.com/): Git is a free and open source distributed version control system.
- [`node`](https://nodejs.org/en/): Node.js® is a JavaScript runtime built on Chrome's V8 JavaScript engine.
- [`pnpm`](https://pnpm.io/): PNPM is a fast, disk space efficient package manager.

##### Windows-specific prerequisites

- [Microsoft Visual C++ v14 Redistributable](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-180#visual-c-v14-redistributable)

#### Building from source

```sh
# Clone the repository
git clone https://github.com/botpress/botpress.git
cd botpress

# Install dependencies
pnpm install

# Build all packages
pnpm run build

# Run Checks
pnpm run check
```

## Licensing

All packages in this repository are open-source software and licensed under the [MIT License](LICENSE). By contributing in this repository, you agree to release your code under this license as well.

Let's build the future of customer support together! 🚀
