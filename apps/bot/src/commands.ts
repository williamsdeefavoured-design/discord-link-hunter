
import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ButtonInteraction,
} from 'discord.js';
import { getConfig } from '@discord-link-hunter/config';
import {
  canonicalizeDiscordInvite,
  DEFAULT_MEMBER_RANGE,
  getSelectableCountries,
  LanguageCode,
  MAX_MEMBER_BOUND,
  RankedInviteResult,
  SearchJob,
  SUPPORTED_LANGUAGES,
  TradingTopic,
  TRADING_TOPICS,
  verifyDiscordInvite,
} from '@discord-link-hunter/core';
import { getRepository, JobQueueManager } from '@discord-link-hunter/db';

export function buildResultsPageEmbed(
  jobId: string,
  results: RankedInviteResult[],
  page: number,
  totalPages: number,
  job?: SearchJob | null,
  excludedCount?: number,
  excludedResults?: RankedInviteResult[]
): EmbedBuilder {
  const verifiedResults = results;
  const otherResults = excludedResults ?? job?.excludedResults ?? [];
  const totalVerified = verifiedResults.length;
  const totalOther = otherResults.length;
  const combinedTotal = totalVerified + totalOther;

  const startIndex = (page - 1) * 5;
  const endIndex = Math.min(startIndex + 5, combinedTotal);

  const title = job?.params?.topics?.length
    ? `🎯 Hunt Results: ${job.params.topics.join(', ').toUpperCase()} (${(job.params.languages || ['en']).join(', ').toUpperCase()})`
    : `🎯 Search Results: ${jobId}`;

  let description =
    `Job ID: \`${jobId}\`\n` +
    `Found **${totalVerified}** active matching communities` +
    (totalOther > 0 ? ` and **${totalOther}** other verified communities` : '') +
    ` (showing page ${page} of ${totalPages}).`;

  if (excludedCount && excludedCount > 0 && totalOther === 0) {
    description += `\n⚠️ *${excludedCount} invalid or expired invitation${excludedCount > 1 ? 's were' : ' was'} excluded from recommendations.*`;
  }

  if (job?.languageFilterNotice) {
    description += `\n⚠️ *${job.languageFilterNotice}*`;
  }

  if (job?.countryFilterNotice) {
    description += `\n🌍 *${job.countryFilterNotice}*`;
  }

  const trimForEmbed = (value: string, length: number) => value.length <= length ? value : value.slice(0, length - 1) + '…';
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(trimForEmbed(title, 256))
    .setDescription(trimForEmbed(description, 4096))
    .setFooter({
      text: `Page ${page} of ${totalPages} • Mode: ${job?.mode || 'live'} • View full details in dashboard`,
    })
    .setTimestamp();

  let hasAddedOtherSectionHeader = false;

  for (let idx = startIndex; idx < endIndex; idx++) {
    if (idx < totalVerified) {
      const res = verifiedResults[idx];
      const rank = idx + 1;
      const serverName = res.invite.community?.name || res.invite.code;
      const members = res.invite.community?.approximateMemberCount
        ? ` (${res.invite.community.approximateMemberCount.toLocaleString()} members)`
        : '';
      const link = `[${serverName}](${res.invite.canonicalUrl})`;
      const explanations =
        res.scoreBreakdown?.explanations?.slice(0, 2).join(' • ') ||
        'Verified invitation';

      const sourcePlatforms = Array.from(
        new Set(res.sources?.map((s) => s.sourcePlatformName || s.sourcePlatform).filter(Boolean))
      );
      const sourcesText = sourcePlatforms.length > 0 ? ` | Via: \`${sourcePlatforms.join(', ')}\`` : '';
      const countryEv = res.countryEvidence || res.invite.community?.countryEvidence;
      const countryText = countryEv?.countryCode
        ? ` | Country: \`${countryEv.countryCode}\` (${countryEv.status === 'verified' ? 'Verified' : 'Declared'})`
        : '';

      embed.addFields({
        name: trimForEmbed(`#${rank} • Score ${res.score}/100: ${serverName}`, 256),
        value:
          `${link}${members}\n` +
          `Status: \`${res.invite.status}\` | Lang: \`${res.detectedLanguage}\`${countryText}${sourcesText}\n` +
          trimForEmbed(`*${explanations}*`, 900),
      });
    } else {
      const otherIdx = idx - totalVerified;
      const res = otherResults[otherIdx];

      if (!hasAddedOtherSectionHeader) {
        hasAddedOtherSectionHeader = true;
        embed.addFields({
          name: '⚠️ Other Communities (Relevance Not Verified)',
          value:
            '*These communities were verified as active Discord servers, but were excluded because there was not sufficient credible evidence that they match the requested trading topic or language. Visible for reference only (not verified matches).*',
        });
      }

      const serverName = res.invite.community?.name || res.invite.code;
      const members = res.invite.community?.approximateMemberCount
        ? ` (${res.invite.community.approximateMemberCount.toLocaleString()} members)`
        : '';
      const link = `[${serverName}](${res.invite.canonicalUrl})`;
      const explanations =
        res.scoreBreakdown?.explanations?.slice(0, 2).join(' • ') ||
        'Active community with unverified topic/language relevance';

      const sourcePlatforms = Array.from(
        new Set(res.sources?.map((s) => s.sourcePlatformName || s.sourcePlatform).filter(Boolean))
      );
      const sourcesText = sourcePlatforms.length > 0 ? ` | Via: \`${sourcePlatforms.join(', ')}\`` : '';
      const countryEv = res.countryEvidence || res.invite.community?.countryEvidence;
      const countryText = countryEv?.countryCode
        ? ` | Country: \`${countryEv.countryCode}\` (${countryEv.status === 'verified' ? 'Verified' : 'Declared'})`
        : '';

      embed.addFields({
        name: trimForEmbed(`⚠️ Other Community #${otherIdx + 1} • Score ${res.score}/100: ${serverName} (Relevance Not Verified)`, 256),
        value:
          `${link}${members}\n` +
          `Status: \`${res.invite.status}\` | Lang: \`${res.detectedLanguage}\`${countryText}${sourcesText}\n` +
          trimForEmbed(`*${explanations}*`, 900),
      });
    }
  }

  return embed;
}

export function buildPaginationRow(
  jobId: string,
  page: number,
  totalPages: number,
  authorId: string,
  statusFilter?: string
): ActionRowBuilder<ButtonBuilder> {
  const statusSuffix = statusFilter && statusFilter !== 'valid' ? `:${statusFilter}` : '';
  const prevButton = new ButtonBuilder()
    .setCustomId(`page:${jobId}:${page - 1}:${authorId}${statusSuffix}`)
    .setLabel('◀ Previous')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(page <= 1);

  const indicatorButton = new ButtonBuilder()
    .setCustomId('page_noop')
    .setLabel(`Page ${page} of ${totalPages}`)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(true);

  const nextButton = new ButtonBuilder()
    .setCustomId(`page:${jobId}:${page + 1}:${authorId}${statusSuffix}`)
    .setLabel('Next ▶')
    .setStyle(ButtonStyle.Primary)
    .setDisabled(page >= totalPages);

  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    prevButton,
    indicatorButton,
    nextButton
  );
}

export async function handleButtonInteraction(
  interaction: ButtonInteraction
): Promise<void> {
  const customId = interaction.customId;
  if (!customId.startsWith('page:') || customId === 'page_noop') {
    return;
  }

  const parts = customId.split(':');
  if (parts.length < 4) {
    return;
  }

  const [, jobId, targetPageStr, authorId, rawStatus] = parts;
  const statusFilter = rawStatus || 'valid';

  if (!jobId || !targetPageStr) {
    return;
  }

  const targetPage = parseInt(targetPageStr, 10);
  if (isNaN(targetPage) || targetPage < 1) {
    return;
  }

  // Anti-spam / Author-only check (instant in-memory verification before deferring)
  if (authorId && interaction.user.id !== authorId) {
    await interaction.reply({
      content: '⚠️ Only the user who ran this search can paginate results.',
      ephemeral: true,
    });
    return;
  }

  // Acknowledge the interaction immediately to prevent Discord's 3-second timeout!
  // deferUpdate() tells Discord the message update is in progress.
  await interaction.deferUpdate();

  try {
    const repo = getRepository();
    const job = await repo.getJob(jobId);
    const allResults = (job?.results || []).filter((r) => r.scoreBreakdown.preferenceMatch !== false);
    const allExcluded = job?.excludedResults || [];

    if (!job && allResults.length === 0 && allExcluded.length === 0) {
      await interaction.followUp({
        content: `❌ Search job \`${jobId}\` was not found.`,
        ephemeral: true,
      });
      return;
    }

    if (allResults.length === 0 && allExcluded.length === 0) {
      await interaction.followUp({
        content: `❌ No results stored for job \`${jobId}\`.`,
        ephemeral: true,
      });
      return;
    }

    // Filter results according to active status filter
    let displayResults = allResults;
    let displayExcluded = allExcluded;
    let excludedCount = 0;
    if (statusFilter === 'valid') {
      displayResults = allResults.filter((r) => r.invite.status === 'valid');
      displayExcluded = allExcluded.filter((r) => r.invite.status === 'valid');
      excludedCount = allResults.length - displayResults.length;
    } else if (statusFilter === 'expired_or_revoked') {
      displayResults = allResults.filter((r) => r.invite.status !== 'valid');
      displayExcluded = allExcluded.filter((r) => r.invite.status !== 'valid');
      excludedCount = allResults.length - displayResults.length;
    }

    const totalCount = displayResults.length + displayExcluded.length;
    const totalPages = Math.ceil(totalCount / 5) || 1;
    const page = Math.max(1, Math.min(targetPage, totalPages));

    const embed = buildResultsPageEmbed(jobId, displayResults, page, totalPages, job, excludedCount, displayExcluded);
    const row = buildPaginationRow(jobId, page, totalPages, authorId, statusFilter);

    // After deferUpdate(), update the message via editReply()
    await interaction.editReply({
      embeds: [embed],
      components: [row],
    });
  } catch (error: unknown) {
    console.error(`[Bot] Failed to paginate results for job ${jobId}:`, error);
    try {
      await interaction.followUp({
        content: '⚠️ Failed to load page results from database.',
        ephemeral: true,
      });
    } catch {
      // ignore
    }
  }
}

export const slashCommands = [
  new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Check bot and system health status'),

  new SlashCommandBuilder()
    .setName('hunt')
    .setDescription('Hunt for verified Discord trading communities')
    .addStringOption((opt) =>
      opt
        .setName('topic')
        .setDescription('Trading market topic')
        .setRequired(true)
        .addChoices(
          { name: 'Forex (FX)', value: 'forex' },
          { name: 'Gold / XAUUSD', value: 'xauusd' },
          { name: 'Stocks / Equities', value: 'stocks' },
          { name: 'Cryptocurrency', value: 'crypto' },
          { name: 'Futures', value: 'futures' },
          { name: 'Options', value: 'options' },
          { name: 'Indices', value: 'indices' },
          { name: 'Day Trading', value: 'day_trading' },
          { name: 'Education & Mentorship', value: 'education' }
        )
    )
    .addStringOption((opt) =>
      opt
        .setName('language')
        .setDescription('Community language')
        .setRequired(false)
        .addChoices(
          { name: 'English (en)', value: 'en' },
          { name: 'German (de)', value: 'de' },
          { name: 'Spanish (es)', value: 'es' },
          { name: 'Portuguese (pt)', value: 'pt' },
          { name: 'French (fr)', value: 'fr' },
          { name: 'Arabic (ar)', value: 'ar' },
          { name: 'Italian (it)', value: 'it' },
          { name: 'Turkish (tr)', value: 'tr' },
          { name: 'Dutch (nl)', value: 'nl' }
        )
    )
    .addIntegerOption((opt) =>
      opt
        .setName('min_members')
        .setDescription('Minimum members (default 800)')
        .setRequired(false)
        .setMinValue(0)
        .setMaxValue(MAX_MEMBER_BOUND)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('max_members')
        .setDescription('Maximum members (default 5000)')
        .setRequired(false)
        .setMinValue(0)
        .setMaxValue(MAX_MEMBER_BOUND)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('limit')
        .setDescription('Max number of invites to find (1-20)')
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('country')
        .setDescription('Country focus ISO alpha-2 code (e.g. US, GB, ES, DE) - African countries excluded')
        .setRequired(false)
    ),

  // Depth 2 remains available internally, but is hidden from guild slash commands.

  new SlashCommandBuilder()
    .setName('verify')
    .setDescription('Check if a Discord invite link is active, safe, and valid')
    .addStringOption((opt) =>
      opt
        .setName('invite')
        .setDescription('Discord invite URL or code')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('results')
    .setDescription('View ranked results from a previous search job')
    .addStringOption((opt) =>
      opt
        .setName('job')
        .setDescription('Job ID')
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('status')
        .setDescription('Filter by invite status (default: valid active only)')
        .setRequired(false)
        .addChoices(
          { name: 'Valid active communities (default)', value: 'valid' },
          { name: 'All communities (including expired/revoked)', value: 'all' },
          { name: 'Expired or revoked only', value: 'expired_or_revoked' }
        )
    ),

  new SlashCommandBuilder()
    .setName('status')
    .setDescription('Check the execution status of a search job')
    .addStringOption((opt) =>
      opt
        .setName('job')
        .setDescription('Job ID')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('export')
    .setDescription('Export search job results as CSV or JSON file')
    .addStringOption((opt) =>
      opt
        .setName('job')
        .setDescription('Job ID')
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('format')
        .setDescription('Export format')
        .setRequired(true)
        .addChoices(
          { name: 'CSV', value: 'csv' },
          { name: 'JSON', value: 'json' }
        )
    ),

  new SlashCommandBuilder()
    .setName('dashboard')
    .setDescription('Get link to the Discord Link Hunter Web Dashboard'),
];

export async function handleInteraction(
  interaction: ChatInputCommandInteraction
) {
  const config = getConfig();

  // Check user authorization if restricted
  if (config.ALLOWED_DISCORD_USER_IDS.length > 0) {
    if (!config.ALLOWED_DISCORD_USER_IDS.includes(interaction.user.id)) {
      await interaction.reply({
        content:
          '⛔ You are not authorized to use Discord Link Hunter commands on this server.',
        ephemeral: true,
      });
      return;
    }
  }

  const { commandName } = interaction;

  // PING
  if (commandName === 'ping') {
    const embed = new EmbedBuilder()
      .setColor(0x00ae86)
      .setTitle('🏓 Discord Link Hunter Status')
      .addFields(
        {
          name: 'Bot Latency',
          value: `${Date.now() - interaction.createdTimestamp}ms`,
          inline: true,
        },
        {
          name: 'Default Search Mode',
          value: `\`live\``,
          inline: true,
        },
        {
          name: 'Database',
          value: config.DATABASE_URL || config.DIRECT_URL ? 'PostgreSQL configured' : 'Local storage',
          inline: true,
        },
        {
          name: 'Serper Configured',
          value: config.SERPER_API_KEY ? '✅ Yes' : '❌ No',
          inline: true,
        },
        {
          name: 'Tavily Configured',
          value: config.TAVILY_API_KEY ? '✅ Yes' : '❌ No',
          inline: true,
        }
      )
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
    return;
  }

  // DASHBOARD
  if (commandName === 'dashboard') {
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('📊 Discord Link Hunter Dashboard')
      .setDescription(
        `Open the web dashboard at:\n**[${config.WEB_ORIGIN}](${config.WEB_ORIGIN})**\n\nMonitor live search jobs, sort by score, view score breakdowns, and export verified communities.`
      )
      .setFooter({
        text: 'Multi-provider Trading Discovery Platform',
      });

    await interaction.reply({ embeds: [embed] });
    return;
  }

  // Repository creation is deferred until after fast commands have returned.
  const repo = getRepository();
  const queue = new JobQueueManager(repo);

  // VERIFY does not require a database query. Keep acknowledgement prompt.
  if (commandName === 'verify') {
    await interaction.deferReply();

    const rawInvite = interaction.options.getString('invite', true);
    const canonical = canonicalizeDiscordInvite(rawInvite);

    if (!canonical) {
      await interaction.editReply({
        content:
          '❌ Invalid Discord invitation format. Please provide a link like `https://discord.gg/code`.',
      });
      return;
    }

    const verified = await verifyDiscordInvite(canonical.code);

    const embed = new EmbedBuilder()
      .setTitle(`Invite Verification: ${canonical.code}`)
      .setColor(verified.status === 'valid' ? 0x22c55e : 0xef4444)
      .addFields(
        {
          name: 'Status',
          value: `\`${verified.status}\``,
          inline: true,
        },
        {
          name: 'Canonical Link',
          value: `[discord.gg/${canonical.code}](${verified.canonicalUrl})`,
          inline: true,
        },
        {
          name: 'Details',
          value: verified.statusReason || 'N/A',
        }
      );

    if (verified.community) {
      embed.addFields(
        {
          name: 'Server Name',
          value: verified.community.name,
          inline: true,
        },
        {
          name: 'Members',
          value: verified.community.approximateMemberCount
            ? verified.community.approximateMemberCount.toLocaleString()
            : 'Hidden',
          inline: true,
        },
        {
          name: 'Online',
          value: verified.community.approximatePresenceCount
            ? verified.community.approximatePresenceCount.toLocaleString()
            : 'Hidden',
          inline: true,
        }
      );

      if (verified.community.description) {
        embed.setDescription(
          verified.community.description.slice(0, 300)
        );
      }
    }

    await interaction.editReply({ embeds: [embed] });
    return;
  }

  // HUNT AND DEEPSEARCH
  if (commandName === 'hunt' || commandName === 'deepsearch') {
    await interaction.deferReply();

    const topic = interaction.options.getString(
      'topic',
      true
    ) as TradingTopic;

    const language = (
      interaction.options.getString('language') || 'en'
    ) as LanguageCode;

    const limit = Math.max(
      1,
      Math.min(interaction.options.getInteger('limit') || 5, 20)
    );

    const minMembers = interaction.options.getInteger('min_members') ?? DEFAULT_MEMBER_RANGE.minMembers;
    const maxMembers = interaction.options.getInteger('max_members') ?? DEFAULT_MEMBER_RANGE.maxMembers;
    if (maxMembers < minMembers) {
      await interaction.editReply({ content: 'Maximum membership must be at least the minimum.' });
      return;
    }

    const countryParam = interaction.options.getString('country')?.trim().toUpperCase();
    if (countryParam && countryParam !== 'ALL') {
      if (!getSelectableCountries().some(({ code }) => code === countryParam)) {
        await interaction.editReply({
          content: `❌ Country \`${countryParam}\` is unavailable. Enter a selectable ISO country code or ALL.`,
        });
        return;
      }
    }

    const depth = commandName === 'deepsearch' ? 2 : 1;

    // User-facing searches are always Live; test fixtures remain in Vitest.
    const mode = 'live' as const;

    // Create job using the selected mode
    const job = await queue.createJob(
      {
        topics: [topic],
        minMembers,
        maxMembers,
        languages: [language],
        country: countryParam && countryParam !== 'ALL' ? countryParam : undefined,
        limit,
        depth,
      },
      interaction.user.id,
      mode
    );

    // Initial response
    const countryLine = countryParam && countryParam !== 'ALL' ? ` | Country: \`${countryParam}\`` : '';
    await interaction.editReply({
      content:
        `🔍 **Discovery Job Queued** (\`${job.id}\`)\n` +
        `Topic: \`${topic}\` | Language: \`${language}\`${countryLine} | ` +
        `Limit: \`${limit}\` | Depth: \`${depth}\` | ` +
        `Mode: **${mode.toUpperCase()}**\n` +
        `*Running search pipeline...*`,
    });

    // Execute search
    const finishedJob = await queue.processJob(job.id);

    if (finishedJob.status === 'failed') {
      await interaction.followUp({
        content:
          `❌ Search job \`${job.id}\` failed: ` +
          `${finishedJob.errorDetails || 'Unknown error'}`,
      });
      return;
    }

    // Default main community results to active, valid invitations
    const allResults = finishedJob.results.filter((r) => r.scoreBreakdown.preferenceMatch !== false);
    const validResults = allResults.filter((r) => r.invite.status === 'valid');
    const excludedCount = allResults.length - validResults.length;
    const displayResults = validResults;
    const displayExcluded = (finishedJob.excludedResults || []).filter((r) => r.invite.status === 'valid');
    const totalCount = displayResults.length + displayExcluded.length;

    if (totalCount === 0) {
      let content = `🎯 **Hunt Completed for ${topic.toUpperCase()} (${language.toUpperCase()})**\nJob ID: \`${job.id}\`\nNo active valid communities matched all strict criteria.`;
      if (excludedCount > 0) {
        content += `\n⚠️ *${excludedCount} invalid or expired invitation${excludedCount > 1 ? 's were' : ' was'} excluded from recommendations.*`;
      }
      if (finishedJob.languageFilterNotice) {
        content += `\n⚠️ *${finishedJob.languageFilterNotice}*`;
      }
      if (finishedJob.countryFilterNotice) {
        content += `\n🌍 *${finishedJob.countryFilterNotice}*`;
      }
      await interaction.followUp({ content });
      return;
    }

    const totalPages = Math.ceil(totalCount / 5) || 1;
    const embed = buildResultsPageEmbed(
      job.id,
      displayResults,
      1,
      totalPages,
      finishedJob,
      excludedCount,
      displayExcluded
    );
    const components =
      totalPages > 1
        ? [buildPaginationRow(job.id, 1, totalPages, interaction.user.id, 'valid')]
        : [];

    await interaction.followUp({ embeds: [embed], components });
    return;
  }

  // STATUS
  if (commandName === 'status') {
    // Acknowledge Discord before querying Supabase
    await interaction.deferReply();

    const jobId = interaction.options.getString('job', true);
    const job = await repo.getJob(jobId);

    if (!job) {
      await interaction.editReply({
        content: `❌ Job \`${jobId}\` not found.`,
      });
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle(`Job Status: ${job.id}`)
      .setColor(
        job.status === 'completed'
          ? 0x22c55e
          : job.status === 'failed'
            ? 0xef4444
            : 0x3b82f6
      )
      .addFields(
        {
          name: 'Status',
          value: `\`${job.status}\``,
          inline: true,
        },
        {
          name: 'Mode',
          value: `\`${job.mode}\``,
          inline: true,
        },
        {
          name: 'Queries Executed',
          value:
            `${job.progress.queriesExecuted}/` +
            `${job.progress.queriesPlanned}`,
          inline: true,
        },
        {
          name: 'URLs Discovered',
          value: `${job.progress.urlsDiscovered}`,
          inline: true,
        },
        {
          name: 'Invites Verified',
          value: `${job.progress.invitesVerified}`,
          inline: true,
        },
        {
          name: 'Valid Invites',
          value: `${job.progress.validInvitesFound}`,
          inline: true,
        }
      );

    if (job.progress.providerErrors.length > 0) {
      embed.addFields({
        name: 'Provider Errors',
        value: job.progress.providerErrors
          .map((e) => `• [${e.provider}] ${e.error}`)
          .slice(0, 3)
          .join('\n'),
      });
    }

    await interaction.editReply({ embeds: [embed] });
    return;
  }

  // RESULTS
  if (commandName === 'results') {
    // Acknowledge Discord before querying saved results
    await interaction.deferReply();

    const jobId = interaction.options.getString('job', true);
    const statusOption = interaction.options.getString('status') || 'valid';
    const job = await repo.getJob(jobId);
    if (!job) {
      await interaction.editReply({ content: '❌ Job not found or permanently deleted: ' + jobId });
      return;
    }
    const results = (job.results || []).filter((r) => r.scoreBreakdown.preferenceMatch !== false);
    const excludedResults = job.excludedResults || [];

    if (results.length === 0 && excludedResults.length === 0) {
      let content = `No results stored for job \`${jobId}\` yet.`;
      if (job?.languageFilterNotice) {
        content = `⚠️ ${job.languageFilterNotice}`;
      }
      await interaction.editReply({
        content,
      });
      return;
    }

    // Filter results by status (default: valid active only)
    let displayResults = results;
    let displayExcluded = excludedResults;
    let excludedCount = 0;
    if (statusOption === 'valid') {
      displayResults = results.filter((r) => r.invite.status === 'valid');
      displayExcluded = excludedResults.filter((r) => r.invite.status === 'valid');
      excludedCount = results.length - displayResults.length;
    } else if (statusOption === 'expired_or_revoked') {
      displayResults = results.filter((r) => r.invite.status !== 'valid');
      displayExcluded = excludedResults.filter((r) => r.invite.status !== 'valid');
      excludedCount = results.length - displayResults.length;
    }

    const totalCount = displayResults.length + displayExcluded.length;
    if (totalCount === 0) {
      let content = `No communities with status \`${statusOption}\` stored for job \`${jobId}\`.`;
      if (excludedCount > 0) {
        content += `\n⚠️ *${excludedCount} invitation${excludedCount > 1 ? 's were' : ' was'} excluded by status filter.*`;
      }
      if (job?.languageFilterNotice) {
        content += `\n⚠️ ${job.languageFilterNotice}`;
      }
      await interaction.editReply({
        content,
      });
      return;
    }

    const totalPages = Math.ceil(totalCount / 5) || 1;
    const embed = buildResultsPageEmbed(jobId, displayResults, 1, totalPages, job, excludedCount, displayExcluded);
    const components =
      totalPages > 1
        ? [buildPaginationRow(jobId, 1, totalPages, interaction.user.id, statusOption)]
        : [];

    await interaction.editReply({ embeds: [embed], components });
    return;
  }

  // EXPORT
  if (commandName === 'export') {
    await interaction.deferReply();

    const jobId = interaction.options.getString('job', true);
    const format = interaction.options.getString('format', true);

    const job = await repo.getJob(jobId);
    const rawResults = job?.results?.length ? job.results : await repo.getJobResults(jobId);
    const results = rawResults.filter((r) => r.scoreBreakdown.preferenceMatch !== false);

    if (results.length === 0) {
      await interaction.editReply({
        content: `No results available to export for job \`${jobId}\`.`,
      });
      return;
    }

    if (format === 'csv') {
      const headers = [
        'Score',
        'Canonical URL',
        'Status',
        'Name',
        'Members',
        'Language',
        'Topics',
        'Requested Min Members',
        'Requested Max Members',
      ];

      const rows = results.map((r) => [
        r.score,
        `"${r.invite.canonicalUrl}"`,
        `"${r.invite.status}"`,
        `"${(r.invite.community?.name || '').replace(/"/g, '""')}"`,
        r.invite.community?.approximateMemberCount ?? '',
        `"${r.detectedLanguage}"`,
        `"${r.detectedTopics.join(', ')}"`,
        job?.params.minMembers ?? '',
        job?.params.maxMembers ?? '',
      ]);

      const csvData = [
        headers.join(','),
        ...rows.map((row) => row.join(',')),
      ].join('\n');

      const attachment = new AttachmentBuilder(
        Buffer.from(csvData),
        {
          name: `job-${jobId}-results.csv`,
        }
      );

      await interaction.editReply({
        content: `📄 Here is your CSV export for job \`${jobId}\`:`,
        files: [attachment],
      });
      return;
    }

    const jsonData = JSON.stringify(results, null, 2);

    const attachment = new AttachmentBuilder(
      Buffer.from(jsonData),
      {
        name: `job-${jobId}-results.json`,
      }
    );

    await interaction.editReply({
      content: `📦 Here is your JSON export for job \`${jobId}\`:`,
      files: [attachment],
    });
    return;
  }
}
