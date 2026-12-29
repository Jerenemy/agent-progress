import type { Chat, Counted, Spend } from '../types'
import { priceOf } from './prices'
import { add } from './track'

/**
 * Adds up the tokens in the transcripts of the chats named, their subagents'
 * included. Only what was written since the last look is read, so a chat with a
 * huge transcript costs its size once. Claude Code writes a message once per
 * part, always with that message's running usage, so only the last one counts.
 *
 * Takes the folder, what the last look answered, then the chats' ids.
 */
export const TOKENS_SCRIPT = `
use strict;
use File::Glob ':bsd_glob';
my ($root, $before, @ids) = @ARGV;
my %was;
for (split /\\n/, $before) { my ($path, @rest) = split /\\t/; $was{$path} = \\@rest }
for my $id (@ids) {
  next unless $id =~ /^[\\w-]+$/;
  for my $path (glob("$root/projects/*/$id.jsonl"), glob("$root/projects/*/$id/subagents/*.jsonl")) {
    next if $path =~ /\\t/;
    my $size = -s $path;
    next unless defined $size;
    my ($at, $last, $open, @done) = @{ $was{$path} || [] };
    ($at, $last, $open, @done) = (0, '-', '-') if !defined $open || $size < $at;
    my %sum;
    for (@done) { my ($key, @n) = split / /; $sum{$key} = \\@n }
    if ($size > $at && open my $in, '<', $path) {
      seek $in, $at, 0;
      while (my $line = <$in>) {
        last unless $line =~ /\\n\\z/;
        $at += length $line;
        next unless index($line, '"usage":{') >= 0 && index($line, '"type":"assistant"') >= 0;
        my ($message) = $line =~ /"id":"(msg_\\w+)"/ or next;
        my ($model) = $line =~ /"model":"([\\w.\\@:-]+)"/;
        my $usage = substr $line, rindex($line, '"usage":{');
        my ($input, $output, $read, $write, $hour, $search) = map { $usage =~ /"$_":(\\d+)/ ? $1 : 0 }
          qw(input_tokens output_tokens cache_read_input_tokens cache_creation_input_tokens ephemeral_1h_input_tokens web_search_requests);
        if ($message ne $last && $open ne '-') {
          my ($key, @n) = split / /, $open;
          $sum{$key}[$_] += $n[$_] for 0 .. 5;
        }
        $last = $message;
        my $key = ($model || 'unknown') . ($usage =~ /"speed":"fast"/ ? '|fast' : '|') . ($input + $read + $write > 100000 ? '|long' : '|');
        $open = join ' ', $key, $input, $output, $read, $write - $hour, $hour, $search;
      }
      close $in;
    }
    print join("\\t", $path, $at, $last, $open, map { "$_ @{$sum{$_}}" } sort keys %sum), "\\n";
  }
}
`

const ZERO: Spend = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 }

function spendOfPart(part: string): Spend {
  const [key = '', ...n] = part.split(' ')
  const [input = 0, output = 0, read = 0, write5 = 0, write60 = 0, searches = 0] = n.map(Number)
  const [model = '', fast, long] = key.split('|')
  const usd = priceOf({ model, isFast: fast === 'fast', isLong: long === 'long', input, output, read, write5, write60, searches })

  return { input, output, cacheRead: read, cacheWrite: write5 + write60, usd }
}

/** What each chat used itself, and its subagents together, with what that costs. */
export function parseTokens(out: string): Record<string, Counted> {
  const found: Record<string, Counted> = {}
  for (const line of out.split('\n')) {
    const [path = '', , , ...parts] = line.split('\t')
    const [, id, isAgent] = /\/([\w-]+)(\/subagents\/[^/]+)?\.jsonl$/.exec(path) ?? []
    if (id === undefined) continue
    const spend = parts.filter(p => p !== '-').map(spendOfPart).reduce(add, ZERO)
    const was = found[id] ?? { own: ZERO, agents: ZERO }
    found[id] = isAgent === undefined ? { ...was, own: add(was.own, spend) } : { ...was, agents: add(was.agents, spend) }
  }

  return found
}

/** Every open chat's tokens together. */
export const everything = (chats: Chat[], counted: Record<string, Counted>): Spend =>
  chats.reduce((sum, c) => {
    const n = counted[c.id]
    return n === undefined ? sum : add(sum, add(n.own, n.agents))
  }, ZERO)

/** The three kinds worth telling apart: what Claude wrote, what it read for the first time, and what it read again. */
export const kinds = (s: Spend) => [
  { name: 'Written', count: s.output },
  { name: 'New', count: s.input + s.cacheWrite },
  { name: 'Reread', count: s.cacheRead },
]
