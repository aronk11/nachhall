//! Channel ordering and spacer detection.
//!
//! TeamSpeak does not send channels in display order. Each channel names its
//! parent and the sibling it sits *below* (`order`, 0 for the first one), so
//! the visible tree has to be rebuilt on the client.

use std::collections::{HashMap, HashSet};

use crate::model::{Spacer, SpacerAlign};

/// The minimal information needed to place a channel in the tree.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Node {
	pub id: u64,
	pub parent: u64,
	/// The id of the sibling directly above this channel, 0 if it is the first.
	pub order: u64,
}

/// Returns `(id, depth)` in display order.
///
/// Tolerates inconsistent data (duplicate `order` values, dangling parents,
/// cycles): every channel is returned exactly once, the broken ones sorted by
/// id after their well-formed siblings, and orphans at the top level.
pub fn order_channels(nodes: &[Node]) -> Vec<(u64, u32)> {
	let ids: HashSet<u64> = nodes.iter().map(|n| n.id).collect();
	let mut children: HashMap<u64, Vec<Node>> = HashMap::new();
	for n in nodes {
		// A channel whose parent we do not know is shown at the top level.
		let parent = if n.parent != 0 && !ids.contains(&n.parent) { 0 } else { n.parent };
		children.entry(parent).or_default().push(*n);
	}

	let mut out = Vec::with_capacity(nodes.len());
	let mut seen = HashSet::with_capacity(nodes.len());
	let mut stack: Vec<(u64, u32)> = sort_siblings(children.remove(&0).unwrap_or_default())
		.into_iter()
		.rev()
		.map(|id| (id, 0))
		.collect();

	loop {
		while let Some((id, depth)) = stack.pop() {
			if !seen.insert(id) {
				continue;
			}
			out.push((id, depth));
			let kids = sort_siblings(children.remove(&id).unwrap_or_default());
			stack.extend(kids.into_iter().rev().map(|k| (k, depth + 1)));
		}
		// Whatever is left is only reachable through a parent cycle.
		let Some(&parent) = children.keys().min() else { break };
		let kids = sort_siblings(children.remove(&parent).unwrap_or_default());
		stack.extend(kids.into_iter().rev().map(|k| (k, 0)));
	}
	out
}

fn sort_siblings(mut siblings: Vec<Node>) -> Vec<u64> {
	siblings.sort_by_key(|n| n.id);
	// Map "the channel above me" -> me. On duplicates the lowest id wins.
	let mut below: HashMap<u64, u64> = HashMap::new();
	for n in &siblings {
		below.entry(n.order).or_insert(n.id);
	}

	let mut out = Vec::with_capacity(siblings.len());
	let mut placed = HashSet::with_capacity(siblings.len());
	let mut cur = 0;
	while let Some(&next) = below.get(&cur) {
		if !placed.insert(next) {
			break;
		}
		out.push(next);
		cur = next;
	}
	out.extend(siblings.iter().map(|n| n.id).filter(|id| !placed.contains(id)));
	out
}

/// Detects TeamSpeak spacer channels such as `[cspacer0]Lobby` or `[*spacer1]---`.
///
/// Only top-level channels can be spacers.
pub fn parse_spacer(name: &str, parent: u64) -> Option<Spacer> {
	if parent != 0 {
		return None;
	}
	let rest = name.strip_prefix('[')?;
	let close = rest.find(']')?;
	let (tag, text) = (&rest[..close], &rest[close + 1..]);
	let idx = tag.find("spacer")?;
	let align = match &tag[..idx] {
		"" | "l" => SpacerAlign::Left,
		"c" => SpacerAlign::Center,
		"r" => SpacerAlign::Right,
		"*" => SpacerAlign::Repeat,
		_ => return None,
	};
	let line = matches!(text, "---" | "..." | "-.-" | "___" | "-..");
	Some(Spacer { align, text: text.to_string(), line })
}

#[cfg(test)]
mod tests {
	use super::*;

	fn n(id: u64, parent: u64, order: u64) -> Node { Node { id, parent, order } }

	#[test]
	fn orders_siblings_by_chain_not_by_id() {
		// Display order: 3, 1, 2
		let nodes = [n(1, 0, 3), n(2, 0, 1), n(3, 0, 0)];
		assert_eq!(order_channels(&nodes), vec![(3, 0), (1, 0), (2, 0)]);
	}

	#[test]
	fn nests_depth_first() {
		let nodes = [n(1, 0, 0), n(2, 0, 1), n(10, 1, 11), n(11, 1, 0), n(20, 11, 0)];
		assert_eq!(order_channels(&nodes), vec![(1, 0), (11, 1), (20, 2), (10, 1), (2, 0)]);
	}

	#[test]
	fn broken_chain_keeps_every_channel() {
		// 2 and 3 both claim to be below 1, 4 points at a channel that does not exist.
		let nodes = [n(1, 0, 0), n(2, 0, 1), n(3, 0, 1), n(4, 0, 99)];
		assert_eq!(order_channels(&nodes), vec![(1, 0), (2, 0), (3, 0), (4, 0)]);
	}

	#[test]
	fn orphans_and_cycles_do_not_vanish() {
		let nodes = [n(1, 0, 0), n(5, 42, 0), n(7, 8, 0), n(8, 7, 0)];
		let got = order_channels(&nodes);
		let mut ids: Vec<u64> = got.iter().map(|x| x.0).collect();
		ids.sort();
		assert_eq!(ids, vec![1, 5, 7, 8]);
		assert_eq!(got[0], (1, 0));
		assert_eq!(got[1], (5, 0));
	}

	#[test]
	fn empty_input() {
		assert!(order_channels(&[]).is_empty());
	}

	#[test]
	fn spacers() {
		let s = parse_spacer("[cspacer0]Lobby", 0).unwrap();
		assert_eq!((s.align, s.text.as_str(), s.line), (SpacerAlign::Center, "Lobby", false));
		let s = parse_spacer("[*spacer12]---", 0).unwrap();
		assert_eq!((s.align, s.line), (SpacerAlign::Repeat, true));
		let s = parse_spacer("[spacer]", 0).unwrap();
		assert_eq!((s.align, s.text.as_str()), (SpacerAlign::Left, ""));
		assert_eq!(parse_spacer("[rspacer]x", 0).unwrap().align, SpacerAlign::Right);
		// Not spacers
		assert!(parse_spacer("[cspacer]Lobby", 3).is_none());
		assert!(parse_spacer("Lobby [spacer]", 0).is_none());
		assert!(parse_spacer("[AFK] Kaffee", 0).is_none());
		assert!(parse_spacer("[xspacer]y", 0).is_none());
		assert!(parse_spacer("[ünïcödé", 0).is_none());
	}
}
