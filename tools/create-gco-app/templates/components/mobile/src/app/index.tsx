import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { fontSize, spacing, useTheme } from '@/theme';
import { apiBaseUrl } from '@/utils/env';

export default function HomeScreen() {
  const { colors } = useTheme();
  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <SafeAreaView style={styles.content}>
        <Text style={[styles.title, { color: colors.text }]}>Welcome</Text>
        <Text style={[styles.body, { color: colors.textMuted }]}>
          Edit <Text style={{ color: colors.tint }}>src/app/index.tsx</Text> to
          get started.
        </Text>
        <Text style={[styles.caption, { color: colors.textMuted }]}>
          API: {apiBaseUrl}
        </Text>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.lg,
  },
  title: {
    fontSize: fontSize.title,
    fontWeight: '600',
  },
  body: {
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  caption: {
    fontSize: fontSize.caption,
  },
});
