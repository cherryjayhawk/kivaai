export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      chat_sessions: {
        Row: {
          contact_id: string | null
          created_at: string | null
          ended_at: string | null
          fingerprint: string | null
          id: string
          ip: unknown
          origin: string | null
          session_token_hash: string
          status: string | null
          tenant_id: string
          user_agent: string | null
        }
        Insert: {
          contact_id?: string | null
          created_at?: string | null
          ended_at?: string | null
          fingerprint?: string | null
          id?: string
          ip?: unknown
          origin?: string | null
          session_token_hash: string
          status?: string | null
          tenant_id: string
          user_agent?: string | null
        }
        Update: {
          contact_id?: string | null
          created_at?: string | null
          ended_at?: string | null
          fingerprint?: string | null
          id?: string
          ip?: unknown
          origin?: string | null
          session_token_hash?: string
          status?: string | null
          tenant_id?: string
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "chat_sessions_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_sessions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      contacts: {
        Row: {
          address_line: string | null
          city: string | null
          delivery_note: string | null
          district: string | null
          email: string | null
          first_seen: string | null
          id: string
          last_seen: string | null
          metadata: Json | null
          name: string | null
          phone: string | null
          postal_code: string | null
          province: string | null
          session_id: string
          source: string | null
          status: string | null
          subdistrict: string | null
          tags: string[] | null
          tenant_id: string
          updated_at: string | null
        }
        Insert: {
          address_line?: string | null
          city?: string | null
          delivery_note?: string | null
          district?: string | null
          email?: string | null
          first_seen?: string | null
          id?: string
          last_seen?: string | null
          metadata?: Json | null
          name?: string | null
          phone?: string | null
          postal_code?: string | null
          province?: string | null
          session_id: string
          source?: string | null
          status?: string | null
          subdistrict?: string | null
          tags?: string[] | null
          tenant_id: string
          updated_at?: string | null
        }
        Update: {
          address_line?: string | null
          city?: string | null
          delivery_note?: string | null
          district?: string | null
          email?: string | null
          first_seen?: string | null
          id?: string
          last_seen?: string | null
          metadata?: Json | null
          name?: string | null
          phone?: string | null
          postal_code?: string | null
          province?: string | null
          session_id?: string
          source?: string | null
          status?: string | null
          subdistrict?: string | null
          tags?: string[] | null
          tenant_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contacts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      documents: {
        Row: {
          chunk_count: number | null
          created_at: string | null
          filename: string
          id: string
          is_active: boolean | null
          mime_type: string | null
          status: string
          storage_path: string
          tenant_id: string
          updated_at: string | null
        }
        Insert: {
          chunk_count?: number | null
          created_at?: string | null
          filename: string
          id?: string
          is_active?: boolean | null
          mime_type?: string | null
          status?: string
          storage_path: string
          tenant_id: string
          updated_at?: string | null
        }
        Update: {
          chunk_count?: number | null
          created_at?: string | null
          filename?: string
          id?: string
          is_active?: boolean | null
          mime_type?: string | null
          status?: string
          storage_path?: string
          tenant_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "documents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      document_chunks: {
        Row: {
          chunk_index: number | null
          content: string
          created_at: string | null
          document_id: string
          embedding: unknown
          id: string
          metadata: Json | null
          tenant_id: string
        }
        Insert: {
          chunk_index?: number | null
          content: string
          created_at?: string | null
          document_id: string
          embedding?: unknown
          id?: string
          metadata?: Json | null
          tenant_id: string
        }
        Update: {
          chunk_index?: number | null
          content?: string
          created_at?: string | null
          document_id?: string
          embedding?: unknown
          id?: string
          metadata?: Json | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "document_chunks_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_chunks_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          content: string
          created_at: string | null
          id: string
          latency_ms: number | null
          role: string
          session_id: string
          tenant_id: string
          tokens_input: number | null
          tokens_output: number | null
          tool_call_id: string | null
          tool_calls: Json | null
        }
        Insert: {
          content: string
          created_at?: string | null
          id?: string
          latency_ms?: number | null
          role: string
          session_id: string
          tenant_id: string
          tokens_input?: number | null
          tokens_output?: number | null
          tool_call_id?: string | null
          tool_calls?: Json | null
        }
        Update: {
          content?: string
          created_at?: string | null
          id?: string
          latency_ms?: number | null
          role?: string
          session_id?: string
          tenant_id?: string
          tokens_input?: number | null
          tokens_output?: number | null
          tool_call_id?: string | null
          tool_calls?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "messages_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "chat_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenants: {
        Row: {
          agent_action_quota: number
          agent_actions_used: number
          allowed_origins: string[]
          api_key_public: string
          api_key_secret: string
          created_at: string | null
          id: string
          is_active: boolean | null
          message_quota: number
          messages_used: number
          midtrans_customer_id: string | null
          midtrans_subscription_id: string | null
          name: string
          plan: string
          shipping_flat_rate_idr: number
          slug: string
          updated_at: string | null
        }
        Insert: {
          agent_action_quota?: number
          agent_actions_used?: number
          allowed_origins?: string[]
          api_key_public: string
          api_key_secret: string
          created_at?: string | null
          id?: string
          is_active?: boolean | null
          message_quota?: number
          messages_used?: number
          midtrans_customer_id?: string | null
          midtrans_subscription_id?: string | null
          name: string
          plan?: string
          shipping_flat_rate_idr?: number
          slug: string
          updated_at?: string | null
        }
        Update: {
          agent_action_quota?: number
          agent_actions_used?: number
          allowed_origins?: string[]
          api_key_public?: string
          api_key_secret?: string
          created_at?: string | null
          id?: string
          is_active?: boolean | null
          message_quota?: number
          messages_used?: number
          midtrans_customer_id?: string | null
          midtrans_subscription_id?: string | null
          name?: string
          plan?: string
          shipping_flat_rate_idr?: number
          slug?: string
          updated_at?: string | null
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      set_tenant_context: { Args: { tenant_id: string }; Returns: undefined }
      get_contact_status_counts: { Args: { p_tenant_id: string }; Returns: { count: number; status: string | null }[] }
      get_widget_buyer_info: { Args: { p_session_id: string; p_tenant_id: string }; Returns: Json }
      save_widget_buyer_info: {
        Args: {
          p_address_line: string
          p_city: string
          p_delivery_note?: string
          p_district: string
          p_email: string
          p_name: string
          p_phone: string
          p_postal_code: string
          p_province: string
          p_session_id: string
          p_subdistrict: string
          p_tenant_id: string
        }
        Returns: Json
      }
      preview_widget_checkout: { Args: { p_session_id: string; p_tenant_id: string }; Returns: Json }
      prepare_qris_checkout_confirmed: {
        Args: { p_expected_items: Json; p_expected_shipping_amount: number; p_session_id: string; p_tenant_id: string }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {},
  },
} as const
